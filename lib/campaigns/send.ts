import { baseUrl } from "@/lib/workspace/context";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, type Tx } from "@/db";
import { campaigns, contacts, links, sends, suppressions, topicOptouts } from "@/db/schema";
import { campaignRecipientsWhere, countCampaignRecipients } from "./audience";
import { assignVariants, decideAt, decideIfDue, releasedSql, testing } from "./ab";
import { AB_MIN_RECIPIENTS, senderMissing } from "./service";
import { textCredentials, quietUntil, quietZone } from "@/lib/channels/settings";
import { sendText, STOPPED } from "@/lib/channels/twilio";
import { withdrawByPhone } from "@/lib/channels/consent";
import { applyMerge, fillProductLink, usesProduct } from "@/lib/email/merge";
import { blocksFor, isPersonal } from "@/lib/email/personal";
import { productFinder, type Who } from "@/lib/shop/personal";
import { ensureCoupon } from "./coupons";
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
  const urls = extractLinks(await campaignHtml(c, { blocks: "shared" }));
  if (urls.length) await db.insert(links).values(urls.map((url) => ({ campaignId, url }))).onConflictDoNothing();
  await db.update(campaigns).set({ status: "sending", startedAt: c.startedAt ?? new Date(), pauseReason: null }).where(and(eq(campaigns.id, campaignId), inArray(campaigns.status, ["draft", "paused"])));
  await enqueueSend(campaignId);
}

/** The flow was paused: its emails become drafts the owner can edit. People already queued wait. */
export async function closeFlowEmails(flowId: string): Promise<void> {
  await db.update(campaigns).set({ status: "draft" }).where(and(eq(campaigns.flowId, flowId), inArray(campaigns.status, ["sending", "paused"])));
}

/**
 * Adds one person to a flow's email. A person gets each flow email once for each occasion (`entryKey`: "" for
 * flows a person goes through once), however often this is called.
 */
export async function queueFlowEmail(campaignId: string, contact: { id: string; email: string }, entryKey = ""): Promise<void> {
  const r = await db.insert(sends).values({ campaignId, contactId: contact.id, email: contact.email, entryKey }).onConflictDoNothing().returning({ id: sends.id });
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
/** The person said no to the campaign's topic, perhaps after the list was fixed. */
async function saidNo(c: Pick<Campaign, "topicId">, contactId: string | null): Promise<boolean> {
  if (!c.topicId || !contactId) return false;
  const [hit] = await db.select({ id: topicOptouts.contactId }).from(topicOptouts).where(and(eq(topicOptouts.contactId, contactId), eq(topicOptouts.topicId, c.topicId))).limit(1);
  return !!hit;
}
const isText = (c: Pick<Campaign, "channel">): c is Campaign & { channel: "sms" | "whatsapp" } => c.channel === "sms" || c.channel === "whatsapp";

/** Moves the campaign to "sending" and fixes who gets it, unless that was already fixed at approval. */
async function freeze(tx: Tx, c: Campaign, from: From = OWNER_START, seen?: Seen): Promise<number | null> {
  const [claimed] = await tx
    .update(campaigns)
    .set({ status: "sending", startedAt: new Date() })
    .where(claimWhere(c.id, from, seen))
    .returning({ id: campaigns.id });
  if (!claimed) return null;
  if (c.recipientsFixedAt) {
    // The owner may have added an A/B test to the approved schedule: pick its test group now.
    const [picked] = await tx.select({ id: sends.id }).from(sends).where(and(eq(sends.campaignId, c.id), sql`${sends.variant} is not null`)).limit(1);
    if (!picked) await assignVariants(tx, c);
    const [n] = await tx.select({ n: sql<number>`count(*)::int` }).from(sends).where(eq(sends.campaignId, c.id));
    return n.n;
  }
  return checkPeople(await fixRecipients(tx, c), seen);
}

/** Writes the recipient list and the tracked links. After this, nobody new joins the campaign. */
async function fixRecipients(tx: Tx, c: Campaign): Promise<number> {
  if (!isText(c)) {
    const urls = extractLinks(await campaignHtml(c, { blocks: "shared" }));
    if (urls.length) await tx.insert(links).values(urls.map((url) => ({ campaignId: c.id, url }))).onConflictDoNothing();
  }
  // A text goes once to each number: the contact added first stands for everyone who shares it.
  const res = isText(c)
    ? await tx.execute(
        sql`insert into sends (campaign_id, contact_id, email, phone)
            select distinct on (${contacts.phone}) ${c.id}, ${contacts.id}, ${contacts.email}, ${contacts.phone} from ${contacts}
            where ${campaignRecipientsWhere(c)}
            order by ${contacts.phone}, ${contacts.createdAt}, ${contacts.id}
            on conflict do nothing`,
      )
    : await tx.execute(
        sql`insert into sends (campaign_id, contact_id, email)
            select ${c.id}, ${contacts.id}, ${contacts.email} from ${contacts}
            where ${campaignRecipientsWhere(c)}
            on conflict do nothing`,
      );
  await assignVariants(tx, c);
  return res.rowCount ?? 0;
}

/** Everything that must be true before a campaign can go out. Returns the recipient count, or why not. */
export async function checkReady(c: Campaign | null, from: From, at?: Date): Promise<{ ok: true; recipients: number } | { ok: false; error: string }> {
  if (!c) return { ok: false, error: "This campaign no longer exists." };
  if (c.flowId) return { ok: false, error: FLOW_EMAIL };
  if (!from.includes(c.status as From[number])) return { ok: false, error: c.status === "awaiting_approval" ? WAITING : ALREADY_SENT };
  if (isText(c)) {
    if (!c.text.trim()) return { ok: false, error: "Write the message first." };
    const creds = await textCredentials();
    if (!creds) return { ok: false, error: "Connect Twilio in Settings first." };
    if (!(c.channel === "sms" ? creds.smsFrom : creds.whatsappFrom)) return { ok: false, error: senderMissing(c.channel) };
  } else {
    if (!(await getActiveProvider())) return { ok: false, error: NO_PROVIDER };
    if (!c.subject.trim()) return { ok: false, error: "Add a subject line." };
  }
  const recipients = await countCampaignRecipients(c);
  if (recipients === 0) return { ok: false, error: "Nobody matches. Choose who gets this campaign." };
  if (testing(c)) {
    if (!c.abTest.subjectB.trim()) return { ok: false, error: "Write the second subject line for the A/B test." };
    if (recipients < AB_MIN_RECIPIENTS) return { ok: false, error: `An A/B test needs at least ${AB_MIN_RECIPIENTS} people. Turn the test off, or choose more people.` };
  }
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
  // The discount code is made now, the owner's start or approval being the yes to it. Nothing is sent if the shop says no.
  const coupon = await ensureCoupon(id, opts.at);
  if (!coupon.ok) return coupon;
  if (coupon.code) c.couponCode = coupon.code;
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

type Claimed = { id: string; contact_id: string | null; email: string; attempts: number; variant: string | null; phone: string | null; entry_key: string };

async function claimBatch(campaignId: string): Promise<Claimed[]> {
  const res = await db.execute<Claimed>(
    sql`update sends set status = 'sending', claimed_at = now()
        where id in (
          select id from sends
          where campaign_id = ${campaignId} and status = 'queued' and (next_attempt_at is null or next_attempt_at <= now())
            and ${releasedSql(campaignId)}
          order by variant nulls last, created_at, id
          for update skip locked
          limit ${BATCH}
        )
        returning id, contact_id, email, attempts, variant, phone, entry_key`,
  );
  return res.rows;
}

/** Marks the campaign finished, or queues the job again for rows waiting on a retry. */
async function finishOrWait(campaignId: string) {
  const res = await db.execute<{ open: string; waiting: string; ready: string; next: Date | null; held: string }>(
    sql`select count(*) filter (where status in ('sending', 'handing')) as open,
               count(*) filter (where status = 'queued') as waiting,
               count(*) filter (where status = 'queued' and ${releasedSql(campaignId)} and (next_attempt_at is null or next_attempt_at <= now())) as ready,
               min(next_attempt_at) filter (where status = 'queued' and ${releasedSql(campaignId)}) as next,
               count(*) filter (where status = 'queued' and not ${releasedSql(campaignId)}) as held
        from sends where campaign_id = ${campaignId}`,
  );
  const r = res.rows[0];
  if (Number(r.waiting) > 0) {
    // Rows that may go now go now. Otherwise wake at the next retry, or when the A/B test is due for rows held for its winner.
    if (Number(r.ready) > 0) return enqueueSend(campaignId);
    const c = await getCampaign(campaignId);
    const due = Number(r.held) > 0 && c && testing(c) && !c.abWinner ? decideAt(c) : null;
    const next = r.next ? new Date(r.next) : null;
    const at = due && (!next || due < next) ? due : next;
    await enqueueSend(campaignId, at && at.getTime() > Date.now() ? at : undefined);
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
export async function runCampaign(id: string, opts: { maxBatches?: number; maxMs?: number; sleep?: (ms: number) => Promise<void>; now?: () => Date } = {}): Promise<void> {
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
  if (testing(c) && !c.abWinner && (await decideIfDue(c))) c = (await getCampaign(id))!;
  if (isText(c)) return textLoop(c, opts, sleep);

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

/** Products chosen for one person bring links nobody had before. They are recorded, so their clicks count too. */
async function addLinks(campaignId: string, html: string, known: Map<string, string>): Promise<void> {
  const fresh = extractLinks(html).filter((u) => !known.has(u));
  if (!fresh.length) return;
  await db.insert(links).values(fresh.map((url) => ({ campaignId, url }))).onConflictDoNothing();
  for (const l of await db.select({ id: links.id, url: links.url }).from(links).where(and(eq(links.campaignId, campaignId), inArray(links.url, fresh)))) known.set(l.url, l.id);
}

const NOT_MADE = "Inboxmill could not put the message together.";
/** A message that could not be put together was not sent: the person is tried again like after any other failure. */
async function unmade(row: Claimed, e: unknown): Promise<void> {
  console.error("[send] could not make the message", row.id, e);
  const attempts = row.attempts + 1;
  await db
    .update(sends)
    .set(attempts >= MAX_ATTEMPTS ? { status: "failed", attempts, error: NOT_MADE } : { status: "queued", attempts, error: NOT_MADE, nextAttemptAt: new Date(Date.now() + RETRY_MINUTES[attempts - 1] * 60_000), claimedAt: null })
    .where(and(eq(sends.id, row.id), eq(sends.status, "sending")));
}

async function sendLoop(
  campaign: Campaign,
  active: NonNullable<Awaited<ReturnType<typeof getActiveProvider>>>,
  opts: { maxBatches?: number; maxMs?: number },
  sleep: (ms: number) => Promise<void>,
): Promise<void> {
  let c = campaign;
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
  /** What each version of the email says. B may have its own preview text, which is part of the HTML. */
  const version = (variant: string | null) => {
    const v = variant ?? (testing(c) ? c.abWinner : null);
    return v === "b" && testing(c) ? { subject: c.abTest.subjectB, previewText: c.abTest.previewTextB.trim() ? c.abTest.previewTextB : c.previewText } : { subject: c.subject, previewText: c.previewText };
  };
  const personal = c.mode === "blocks" && isPersonal(c.blocks);
  const finder = productFinder();
  /** Emails already rendered: the same blocks and words give the same HTML. */
  const rendered = new Map<string, string>();
  const htmlOf = async (previewText: string, who: Who): Promise<string> => {
    const blocks = personal ? await blocksFor(c.blocks, who, finder) : c.blocks;
    const key = personal ? JSON.stringify([previewText, blocks]) : previewText;
    const hit = rendered.get(key);
    if (hit !== undefined) return hit;
    const html = await campaignHtml({ ...c, previewText }, { blocks });
    if (rendered.size >= 200) rendered.clear();
    rendered.set(key, html);
    return html;
  };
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
    // Another run may have picked the A/B winner since this one started.
    if (testing(c) && !c.abWinner) c = (await getCampaign(id)) ?? c;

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
      if (!contact || contact.status !== "subscribed" || blocked || (await saidNo(c, row.contact_id))) {
        await db.update(sends).set({ status: "skipped" }).where(mine);
        continue;
      }

      const who: Who = { contactId: row.contact_id!, entryKey: row.entry_key };
      const v = version(row.variant);
      let email: ReturnType<typeof prepareForRecipient>;
      try {
        let html = await htmlOf(v.previewText, who);
        const about = /^(stock|price):/.test(row.entry_key);
        const product = about || usesProduct(v.subject, html) ? await finder.subject(who) : null;
        if (about && !product) {
          // "It is back" or "it costs less", about something that sold out or was withdrawn since.
          await db.update(sends).set({ status: "skipped", error: "The product can no longer be bought." }).where(mine);
          continue;
        }
        const linked = fillProductLink(html, product?.url);
        const changed = linked !== html;
        html = linked;
        if (personal || changed) await addLinks(id, html, linkIds);
        email = prepareForRecipient({
          base: await baseUrl(),
          subject: v.subject,
          html,
          contact: { email: contact.email, firstName: contact.firstName, lastName: contact.lastName, fields: (contact.fields ?? {}) as Record<string, string>, coupon: c.couponCode, product },
          sendId: row.id,
          linkIds,
        });
      } catch (e) {
        // Nothing was handed over. This person is tried again later, and the others are not held up.
        await unmade(row, e);
        if (++failuresInARow >= MAX_FAILURES_IN_A_ROW) return stop(`Stopped after ${MAX_FAILURES_IN_A_ROW} failures in a row. ${NOT_MADE}`, rows.slice(at + 1));
        continue;
      }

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
    // A sending campaign is woken when its next row is due (a retry, or an A/B winner), not every minute.
    if (c?.status === "sending") await finishOrWait(row.id);
    else if (waiting || c?.status === "scheduled") await enqueueSend(row.id);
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

/** Texts go one a second: the limit of an ordinary Twilio number. */
const TEXT_GAP_MS = 1000;

/**
 * The SMS or WhatsApp version of sendLoop: the same claiming and "handing" safety, quiet hours,
 * consent looked at again for each person, and a STOP reply taking consent back.
 */
async function textLoop(c: Campaign & { channel: "sms" | "whatsapp" }, opts: { maxBatches?: number; maxMs?: number; now?: () => Date }, sleep: (ms: number) => Promise<void>): Promise<void> {
  const id = c.id;
  const now = opts.now ?? (() => new Date());
  const creds = await textCredentials();
  if (!creds || !(c.channel === "sms" ? creds.smsFrom : creds.whatsappFrom)) return pauseCampaign(id, creds ? senderMissing(c.channel) : "Twilio is not connected.");
  const zone = await quietZone();
  const consent = c.channel === "sms" ? contacts.smsConsentAt : contacts.whatsappConsentAt;
  const started = Date.now();
  const finder = productFinder();
  const aboutProduct = usesProduct(c.text);
  let failuresInARow = 0;

  for (let batch = 0; ; batch++) {
    if (opts.maxBatches !== undefined && batch >= opts.maxBatches) return;
    if (opts.maxMs !== undefined && Date.now() - started > opts.maxMs) return enqueueSend(id);
    const wait = quietUntil(now(), zone);
    if (wait) return enqueueSend(id, wait);
    const [state] = await db.select({ status: campaigns.status }).from(campaigns).where(eq(campaigns.id, id));
    if (state?.status !== "sending") return;

    const rows = await claimBatch(id);
    if (rows.length === 0) return finishOrWait(id);
    const back = (unsent: Claimed[]) => (unsent.length ? db.update(sends).set({ status: "queued", claimedAt: null }).where(and(inArray(sends.id, unsent.map((r) => r.id)), eq(sends.status, "sending"))) : null);

    for (const [at, row] of rows.entries()) {
      const began = Date.now();
      // Quiet hours can begin in the middle of a batch.
      const late = quietUntil(now(), zone);
      if (late) {
        await back(rows.slice(at));
        return enqueueSend(id, late);
      }
      const mine = and(eq(sends.id, row.id), eq(sends.status, "sending"));
      const going = sql`exists (select 1 from ${campaigns} where ${campaigns.id} = ${id} and ${campaigns.status} = 'sending')`;
      const [person] = row.contact_id
        ? await db
            .select({ email: contacts.email, firstName: contacts.firstName, lastName: contacts.lastName, fields: contacts.fields, status: contacts.status, phone: contacts.phone, consent })
            .from(contacts)
            .where(eq(contacts.id, row.contact_id))
        : [];
      // Consent is looked at now: someone may have withdrawn it, or changed their number, since the list was fixed.
      if (!person || !person.consent || !person.phone || person.phone !== row.phone || person.status === "complained" || person.status === "pending" || (await saidNo(c, row.contact_id))) {
        await db.update(sends).set({ status: "skipped" }).where(mine);
        continue;
      }
      let body: string;
      try {
        body = applyMerge(c.text, { email: person.email, firstName: person.firstName, lastName: person.lastName, fields: (person.fields ?? {}) as Record<string, string>, coupon: c.couponCode, product: aboutProduct ? await finder.subject({ contactId: row.contact_id!, entryKey: row.entry_key }) : null }, "none");
      } catch (e) {
        await unmade(row, e);
        if (++failuresInARow >= MAX_FAILURES_IN_A_ROW) {
          await back(rows.slice(at + 1));
          return pauseCampaign(id, `Stopped after ${MAX_FAILURES_IN_A_ROW} failures in a row. ${NOT_MADE}`);
        }
        continue;
      }
      const [handing] = await db.update(sends).set({ status: "handing", handedAt: new Date() }).where(and(mine, going)).returning({ id: sends.id });
      if (!handing) {
        const [s] = await db.select({ status: campaigns.status }).from(campaigns).where(eq(campaigns.id, id));
        if (s?.status === "sending") continue;
        await back(rows.slice(at));
        return;
      }
      const r = await sendText(creds, c.channel, person.phone, body);
      const handed = and(eq(sends.id, row.id), eq(sends.status, "handing"));
      failuresInARow = r.ok ? 0 : failuresInARow + 1;
      if (r.ok) await db.update(sends).set({ status: "sent", sentAt: new Date(), providerMessageId: r.id, error: null }).where(handed);
      else if (r.status === 429 || (r.status ?? 0) >= 500) {
        // Twilio is busy or down: try this person again later, not a failure of theirs.
        const attempts = row.attempts + 1;
        if (attempts >= MAX_ATTEMPTS) await db.update(sends).set({ status: "failed", attempts, error: r.error }).where(handed);
        else
          await db
            .update(sends)
            .set({ status: "queued", attempts, error: r.error, nextAttemptAt: new Date(Date.now() + RETRY_MINUTES[attempts - 1] * 60_000), claimedAt: null, handedAt: null })
            .where(handed);
      } else if (r.error === "Could not reach Twilio.") {
        // It may have gone out. Never send again without the owner asking.
        await db.update(sends).set({ status: "unconfirmed", error: r.error }).where(handed);
      } else if (/refused the Account SID/.test(r.error)) {
        await db.update(sends).set({ status: "queued", error: r.error, claimedAt: null, handedAt: null }).where(handed);
        await back(rows.slice(at + 1));
        return pauseCampaign(id, `${r.error} Check Twilio in Settings, then resume.`);
      } else {
        await db.update(sends).set({ status: "failed", error: r.error }).where(handed);
        if (r.code === STOPPED) await withdrawByPhone(person.phone, c.channel);
      }
      if (failuresInARow >= MAX_FAILURES_IN_A_ROW) {
        await back(rows.slice(at + 1));
        return pauseCampaign(id, `Stopped after ${MAX_FAILURES_IN_A_ROW} failures in a row. Last error: ${!r.ok ? r.error : ""}`);
      }
      await sleep(Math.max(0, TEXT_GAP_MS - (Date.now() - began)));
    }
  }
}
