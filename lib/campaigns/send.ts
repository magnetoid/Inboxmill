import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, type Tx } from "@/db";
import { campaigns, contacts, links, sends, suppressions } from "@/db/schema";
import { countRecipients, parseFilter, recipientsWhere } from "@/lib/contacts/filter";
import { extractLinks, prepareForRecipient } from "@/lib/email/tracking";
import { getActiveProvider } from "@/lib/providers";
import { dropWaiting, enqueue, JOBS } from "@/lib/queue";
import { emit } from "@/lib/events/emit";
import { ALREADY_SENT, FLOW_EMAIL, campaignHtml, getCampaign, NO_PROVIDER, WAITING, type Campaign } from "./service";

const BATCH = 50;
const MAX_ATTEMPTS = 5;
/** Minutes to wait before attempt 2, 3, 4 and 5. */
const RETRY_MINUTES = [1, 5, 30, 120];
const STUCK_MS = 5 * 60_000;
/** This many failures in a row means the provider is in trouble, not the recipients. */
const MAX_FAILURES_IN_A_ROW = 10;

const filterOf = (c: Campaign) => (c.filter == null ? null : parseFilter(c.filter));

/**
 * Queues the campaign job. One job per campaign; a failed enqueue is picked up by recovery within a minute.
 * The queue keeps only one waiting job per campaign, so an older one (a cancelled schedule, a retry
 * wait) is removed first; otherwise the new job would be dropped and the campaign would sit until the old time.
 */
async function enqueueSend(campaignId: string, startAfter?: Date) {
  try {
    await dropWaiting(JOBS.sendCampaign, campaignId);
    await enqueue(JOBS.sendCampaign, { campaignId }, { singletonKey: campaignId, startAfter });
  } catch (e) {
    console.error("[send] could not queue campaign", campaignId, e);
  }
}

type From = ("draft" | "scheduled" | "awaiting_approval")[];

/** What the owner had on screen when approving: which request, and how many people. */
export type Seen = { requestedAt: Date; recipients: number };
export const REQUEST_CHANGED = "This request changed since you opened it. Look at it again before you approve.";
export const PEOPLE_CHANGED = "The people who would get this changed since you opened it. Look at it again before you approve.";
/** Opens a flow's email for sending: its links are recorded for click tracking and it takes people one at a time. */
export async function openFlowEmail(campaignId: string): Promise<void> {
  const c = await getCampaign(campaignId);
  if (!c?.flowId) return;
  const urls = extractLinks(await campaignHtml(c));
  if (urls.length) await db.insert(links).values(urls.map((url) => ({ campaignId, url }))).onConflictDoNothing();
  await db.update(campaigns).set({ status: "sending", startedAt: c.startedAt ?? new Date(), pauseReason: null }).where(and(eq(campaigns.id, campaignId), inArray(campaigns.status, ["draft", "paused"])));
  await enqueueSend(campaignId);
}

/** The flow was paused: its emails become drafts the owner can edit. People already queued wait. */
export async function closeFlowEmails(flowId: string): Promise<void> {
  await db.update(campaigns).set({ status: "draft" }).where(and(eq(campaigns.flowId, flowId), inArray(campaigns.status, ["sending", "paused"])));
}

/** Adds one person to a flow's email. A person gets each flow email once, however often this is called. */
export async function queueFlowEmail(campaignId: string, contact: { id: string; email: string }): Promise<void> {
  const r = await db.insert(sends).values({ campaignId, contactId: contact.id, email: contact.email }).onConflictDoNothing().returning({ id: sends.id });
  if (r.length) await enqueueSend(campaignId);
}

class PeopleChanged extends Error {}
/** The claim also holds only for the request the owner saw, when there is one. */
const claimWhere = (id: string, from: From, seen?: Seen) =>
  and(eq(campaigns.id, id), inArray(campaigns.status, from), ...(seen ? [eq(campaigns.requestedAt, seen.requestedAt)] : []));
const checkPeople = (n: number, seen?: Seen) => {
  // Thrown inside the transaction, so the claim and the list are undone together.
  if (seen && n !== seen.recipients) throw new PeopleChanged();
  return n;
};
const OWNER_START: From = ["draft", "scheduled"];

/** Moves the campaign to "sending" and fixes who gets it, unless that was already fixed at approval. */
async function freeze(tx: Tx, c: Campaign, from: From = OWNER_START, seen?: Seen): Promise<number | null> {
  const [claimed] = await tx
    .update(campaigns)
    .set({ status: "sending", startedAt: new Date() })
    .where(claimWhere(c.id, from, seen))
    .returning({ id: campaigns.id });
  if (!claimed) return null;
  if (c.recipientsFixedAt) {
    const [n] = await tx.select({ n: sql<number>`count(*)::int` }).from(sends).where(eq(sends.campaignId, c.id));
    return n.n;
  }
  return checkPeople(await fixRecipients(tx, c), seen);
}

/** Writes the recipient list and the tracked links. After this, nobody new joins the campaign. */
async function fixRecipients(tx: Tx, c: Campaign): Promise<number> {
  const urls = extractLinks(await campaignHtml(c));
  if (urls.length) await tx.insert(links).values(urls.map((url) => ({ campaignId: c.id, url }))).onConflictDoNothing();
  const res = await tx.execute(
    sql`insert into sends (campaign_id, contact_id, email)
        select ${c.id}, ${contacts.id}, ${contacts.email} from ${contacts}
        where ${recipientsWhere(filterOf(c))}
        on conflict do nothing`,
  );
  return res.rowCount ?? 0;
}

/** Everything that must be true before a campaign can go out. Returns the recipient count, or why not. */
export async function checkReady(c: Campaign | null, from: From, at?: Date): Promise<{ ok: true; recipients: number } | { ok: false; error: string }> {
  if (!c) return { ok: false, error: "This campaign no longer exists." };
  if (c.flowId) return { ok: false, error: FLOW_EMAIL };
  if (!from.includes(c.status as From[number])) return { ok: false, error: c.status === "awaiting_approval" ? WAITING : ALREADY_SENT };
  if (!(await getActiveProvider())) return { ok: false, error: NO_PROVIDER };
  if (!c.subject.trim()) return { ok: false, error: "Add a subject line." };
  const recipients = await countRecipients(filterOf(c));
  if (recipients === 0) return { ok: false, error: "Nobody matches. Choose who gets this campaign." };
  if (at && at.getTime() <= Date.now()) return { ok: false, error: "Choose a time in the future." };
  return { ok: true, recipients };
}

/**
 * Starts or schedules a campaign. `from: "awaiting_approval"` is the owner approving an agent's request;
 * with `fixRecipientsNow` the recipient list of a scheduled send is written at once instead of at send time.
 */
export async function startCampaign(
  id: string,
  opts: { at?: Date; fixRecipientsNow?: boolean; from?: "awaiting_approval"; seen?: Seen } = {},
): Promise<{ ok: true; recipients: number } | { ok: false; error: string }> {
  const from: From = opts.from ? [opts.from] : OWNER_START;
  const c = await getCampaign(id);
  const ready = await checkReady(c, from, opts.at);
  if (!ready.ok || !c) return ready.ok ? { ok: false, error: ALREADY_SENT } : ready;
  const seen = opts.seen;
  // The content read above is the content of this request only if it is still the request the owner saw.
  if (seen && c.requestedAt?.getTime() !== seen.requestedAt.getTime()) return { ok: false, error: REQUEST_CHANGED };
  try {
    return await claimAndQueue(id, c, from, ready.recipients, opts);
  } catch (e) {
    if (e instanceof PeopleChanged) return { ok: false, error: PEOPLE_CHANGED };
    throw e;
  }
}

async function claimAndQueue(
  id: string,
  c: Campaign,
  from: From,
  counted: number,
  opts: { at?: Date; fixRecipientsNow?: boolean; seen?: Seen },
): Promise<{ ok: true; recipients: number } | { ok: false; error: string }> {
  const seen = opts.seen;
  const lost = seen ? REQUEST_CHANGED : ALREADY_SENT;
  if (opts.at) {
    const at = opts.at;
    const recipients = await db.transaction(async (tx) => {
      const [claimed] = await tx
        .update(campaigns)
        .set({ status: "scheduled", scheduledAt: at, recipientsFixedAt: opts.fixRecipientsNow ? new Date() : null })
        .where(claimWhere(id, from, seen))
        .returning({ id: campaigns.id });
      if (!claimed) return null;
      // Without fixRecipientsNow, recipients are fixed when the job fires, so people who join before then are included.
      return opts.fixRecipientsNow ? checkPeople(await fixRecipients(tx, c), seen) : counted;
    });
    if (recipients === null) return { ok: false, error: lost };
    await enqueueSend(id, at);
    return { ok: true, recipients };
  }

  const frozen = await db.transaction((tx) => freeze(tx, c, from, seen));
  if (frozen === null) return { ok: false, error: lost };
  await enqueueSend(id);
  return { ok: true, recipients: frozen };
}

/** `reason` is set when sending stops by itself, so the owner can see why. */
export async function pauseCampaign(id: string, reason: string | null = null): Promise<void> {
  await db.update(campaigns).set({ status: "paused", pauseReason: reason }).where(and(eq(campaigns.id, id), eq(campaigns.status, "sending")));
}

export async function resumeCampaign(id: string): Promise<void> {
  const [row] = await db.update(campaigns).set({ status: "sending", pauseReason: null }).where(and(eq(campaigns.id, id), eq(campaigns.status, "paused"))).returning({ id: campaigns.id });
  if (row) await enqueueSend(id);
}

/** Ends a paused campaign for good: people who have not had it yet are skipped. */
export async function stopCampaign(id: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx
      .update(campaigns)
      .set({ status: "cancelled", finishedAt: new Date() })
      .where(and(eq(campaigns.id, id), eq(campaigns.status, "paused"), isNull(campaigns.flowId)))
      .returning({ id: campaigns.id });
    if (row) await tx.update(sends).set({ status: "skipped", claimedAt: null }).where(and(eq(sends.campaignId, id), inArray(sends.status, ["queued", "sending"])));
  });
}

export async function cancelCampaign(id: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx
      .update(campaigns)
      .set({ status: "draft", scheduledAt: null, recipientsFixedAt: null })
      .where(and(eq(campaigns.id, id), eq(campaigns.status, "scheduled")))
      .returning({ id: campaigns.id });
    // A recipient list fixed at approval belongs to that approval; a later send starts fresh.
    if (row) await tx.delete(sends).where(eq(sends.campaignId, id));
  });
  await dropWaiting(JOBS.sendCampaign, id).catch((e) => console.error("[send] could not remove the scheduled job", id, e));
}

type Claimed = { id: string; contact_id: string | null; email: string; attempts: number };

async function claimBatch(campaignId: string): Promise<Claimed[]> {
  const res = await db.execute<Claimed>(
    sql`update sends set status = 'sending', claimed_at = now()
        where id in (
          select id from sends
          where campaign_id = ${campaignId} and status = 'queued' and (next_attempt_at is null or next_attempt_at <= now())
          order by created_at, id
          for update skip locked
          limit ${BATCH}
        )
        returning id, contact_id, email, attempts`,
  );
  return res.rows;
}

/** Marks the campaign finished, or queues the job again for rows waiting on a retry. */
async function finishOrWait(campaignId: string) {
  const res = await db.execute<{ open: string; waiting: string; next: Date | null }>(
    sql`select count(*) filter (where status in ('sending', 'handing')) as open,
               count(*) filter (where status = 'queued') as waiting,
               min(next_attempt_at) filter (where status = 'queued') as next
        from sends where campaign_id = ${campaignId}`,
  );
  const r = res.rows[0];
  if (Number(r.waiting) > 0) {
    await enqueueSend(campaignId, r.next ? new Date(r.next) : undefined);
    return;
  }
  if (Number(r.open) > 0) return; // another worker, or recovery, deals with these
  // A flow's email is never finished: the flow keeps adding people to it.
  const [own] = await db.select({ flowId: campaigns.flowId }).from(campaigns).where(eq(campaigns.id, campaignId));
  if (own?.flowId) return;
  const [done] = await db
    .update(campaigns)
    .set({ status: "sent", finishedAt: new Date() })
    .where(and(eq(campaigns.id, campaignId), eq(campaigns.status, "sending")))
    .returning({ id: campaigns.id, name: campaigns.name, subject: campaigns.subject, finishedAt: campaigns.finishedAt });
  if (done) {
    const [n] = (await db.execute<{ sent: string; failed: string }>(sql`select count(*) filter (where status in ('sent', 'bounced', 'complained')) as sent, count(*) filter (where status = 'failed') as failed from sends where campaign_id = ${campaignId}`)).rows;
    await emit("campaign.sent", { campaign: { id: done.id, name: done.name, subject: done.subject, finished_at: done.finishedAt?.toISOString() ?? null, sent: Number(n?.sent ?? 0), failed: Number(n?.failed ?? 0) } });
  }
}

/**
 * The campaign job. Safe to run more than once at the same time: rows are claimed
 * with SKIP LOCKED, and a row is marked "handing" before the provider is called, so
 * a crash can never lead to a second email without the owner asking for it.
 */
export async function runCampaign(id: string, opts: { maxBatches?: number; maxMs?: number; sleep?: (ms: number) => Promise<void> } = {}): Promise<void> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let c = await getCampaign(id);
  if (!c) return;

  if (c.status === "scheduled") {
    if (c.scheduledAt && c.scheduledAt.getTime() > Date.now()) return enqueueSend(id, c.scheduledAt);
    const scheduled = c;
    if ((await db.transaction((tx) => freeze(tx, scheduled))) === null) return;
    c = (await getCampaign(id))!;
  }
  if (c.status !== "sending") return;

  const active = await getActiveProvider({ keepOpen: true });
  if (!active) {
    // Nothing can go out. Pause, so the owner sees it and can resume after connecting a provider.
    return pauseCampaign(id, "No mail provider is connected.");
  }
  try {
    await sendLoop(c, active, opts, sleep);
  } finally {
    active.provider.close?.();
  }
}

async function sendLoop(
  c: Campaign,
  active: NonNullable<Awaited<ReturnType<typeof getActiveProvider>>>,
  opts: { maxBatches?: number; maxMs?: number },
  sleep: (ms: number) => Promise<void>,
): Promise<void> {
  const id = c.id;
  let failuresInARow = 0;
  /** Stops the run because the provider is in trouble: rows claimed but not sent go back in the queue. */
  const release = async (status: "queued" | "skipped", unsent: Claimed[]) => {
    if (unsent.length) await db.update(sends).set({ status, claimedAt: null }).where(and(inArray(sends.id, unsent.map((r) => r.id)), eq(sends.status, "sending")));
  };
  const stop = async (reason: string, unsent: Claimed[]) => {
    await release("queued", unsent);
    await pauseCampaign(id, reason);
  };
  const html = await campaignHtml(c);
  const linkIds = new Map((await db.select().from(links).where(eq(links.campaignId, id))).map((l) => [l.url, l.id]));
  const gap = 1000 / Math.max(1, active.ratePerSecond);
  const started = Date.now();

  for (let batch = 0; ; batch++) {
    if (opts.maxBatches !== undefined && batch >= opts.maxBatches) return;
    if (opts.maxMs !== undefined && Date.now() - started > opts.maxMs) return enqueueSend(id);
    const [now] = await db.select({ status: campaigns.status }).from(campaigns).where(eq(campaigns.id, id));
    if (now?.status !== "sending") return;

    const rows = await claimBatch(id);
    if (rows.length === 0) return finishOrWait(id);

    for (const [at, row] of rows.entries()) {
      const began = Date.now();
      const mine = and(eq(sends.id, row.id), eq(sends.status, "sending"));
      // Pausing or stopping takes effect between two emails, not between two batches.
      const going = sql`exists (select 1 from ${campaigns} where ${campaigns.id} = ${id} and ${campaigns.status} = 'sending')`;
      const [contact] = row.contact_id
        ? await db
            .select({ email: contacts.email, firstName: contacts.firstName, lastName: contacts.lastName, fields: contacts.fields, status: contacts.status })
            .from(contacts)
            .where(eq(contacts.id, row.contact_id))
        : [];
      const [blocked] = await db.select({ email: suppressions.email }).from(suppressions).where(eq(suppressions.email, row.email));
      if (!contact || contact.status !== "subscribed" || blocked) {
        await db.update(sends).set({ status: "skipped" }).where(mine);
        continue;
      }

      const email = prepareForRecipient({
        html,
        subject: c.subject,
        contact: { email: contact.email, firstName: contact.firstName, lastName: contact.lastName, fields: (contact.fields ?? {}) as Record<string, string> },
        sendId: row.id,
        linkIds,
      });

      // Committed before the provider is called. If we crash after this point the row
      // ends up "unconfirmed" and is never re-sent automatically.
      const [handing] = await db.update(sends).set({ status: "handing", handedAt: new Date() }).where(and(mine, going)).returning({ id: sends.id });
      if (!handing) {
        const [now] = await db.select({ status: campaigns.status }).from(campaigns).where(eq(campaigns.id, id));
        if (now?.status === "sending") continue; // recovery took the row back; whoever claims it next sends it
        return release(now?.status === "cancelled" ? "skipped" : "queued", rows.slice(at));
      }

      let result;
      try {
        result = await active.provider.send({ to: row.email, subject: email.subject, html: email.html, text: email.text, headers: email.headers });
      } catch (e) {
        // The provider driver itself broke; we cannot tell whether the email left.
        result = { ok: false as const, permanent: false, scope: "unknown" as const, error: e instanceof Error ? e.message : String(e) };
      }

      const handed = and(eq(sends.id, row.id), eq(sends.status, "handing"));
      failuresInARow = result.ok ? 0 : failuresInARow + 1;
      if (result.ok) {
        await db.update(sends).set({ status: "sent", sentAt: new Date(), providerMessageId: result.messageId, error: null }).where(handed);
      } else if (result.scope === "unknown") {
        // It may have gone out. Never send again without the owner asking.
        await db.update(sends).set({ status: "unconfirmed", error: result.error }).where(handed);
      } else if (result.scope === "account") {
        // Not this person's fault: put them back untouched and stop until the owner has fixed the provider.
        await db.update(sends).set({ status: "queued", error: result.error, claimedAt: null, handedAt: null }).where(handed);
        return stop(`Your mail provider refused to send: ${result.error}`, rows.slice(at + 1));
      } else if (result.permanent) {
        await db.update(sends).set({ status: "failed", error: result.error }).where(handed);
      } else {
        const attempts = row.attempts + 1;
        if (attempts >= MAX_ATTEMPTS) await db.update(sends).set({ status: "failed", attempts, error: result.error }).where(handed);
        else
          await db
            .update(sends)
            .set({ status: "queued", attempts, error: result.error, nextAttemptAt: new Date(Date.now() + RETRY_MINUTES[attempts - 1] * 60_000), claimedAt: null, handedAt: null })
            .where(handed);
      }
      if (failuresInARow >= MAX_FAILURES_IN_A_ROW) {
        return stop(`Stopped after ${MAX_FAILURES_IN_A_ROW} failures in a row. Last error: ${!result.ok ? result.error : ""}`, rows.slice(at + 1));
      }
      // "Emails per second" is a ceiling: wait only for what is left of this email's slot.
      await sleep(Math.max(0, gap - (Date.now() - began)));
    }
  }
}

/**
 * Runs every minute. Rows claimed but never handed over go back in the queue; rows that were
 * being handed to the provider when the worker died become "unconfirmed", because the email
 * may or may not have gone out. Campaigns left without a job are queued again.
 */
export async function recoverStuckSends(now: Date = new Date()): Promise<{ requeued: number; unconfirmed: number }> {
  const cutoff = new Date(now.getTime() - STUCK_MS);
  const requeued = await db.execute(sql`update sends set status = 'queued', claimed_at = null where status = 'sending' and claimed_at < ${cutoff}`);
  const unconfirmed = await db.execute(sql`update sends set status = 'unconfirmed' where status = 'handing' and handed_at < ${cutoff}`);

  const due = await db.execute<{ id: string }>(
    sql`select c.id from campaigns c
        where (c.status = 'scheduled' and c.scheduled_at <= ${now})
           or (c.status = 'sending' and not exists (select 1 from sends s where s.campaign_id = c.id and s.status in ('sending', 'handing')))`,
  );
  for (const row of due.rows) {
    const [waiting] = await db.select({ id: sends.id }).from(sends).where(and(eq(sends.campaignId, row.id), eq(sends.status, "queued"))).limit(1);
    const c = await getCampaign(row.id);
    if (c?.status === "sending" && !waiting) await finishOrWait(row.id);
    else await enqueueSend(row.id);
  }
  return { requeued: requeued.rowCount ?? 0, unconfirmed: unconfirmed.rowCount ?? 0 };
}

/** The owner chose to email the "may or may not have gone out" people again. */
export async function resendUnconfirmed(campaignId: string): Promise<number> {
  return db.transaction(async (tx) => {
    const res = await tx.execute(
      sql`update sends set status = 'queued', next_attempt_at = null, claimed_at = null, handed_at = null
          where campaign_id = ${campaignId} and status = 'unconfirmed'
            and exists (select 1 from campaigns c where c.id = ${campaignId} and c.status <> 'cancelled')`,
    );
    const n = res.rowCount ?? 0;
    if (n > 0) await tx.update(campaigns).set({ status: "sending", finishedAt: null }).where(and(eq(campaigns.id, campaignId), inArray(campaigns.status, ["sent", "sending"])));
    return n;
  }).then(async (n) => {
    if (n > 0) await enqueueSend(campaignId);
    return n;
  });
}
