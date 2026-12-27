import { m } from "@/lib/i18n/translate";
import { customerLocale, customerT } from "@/lib/i18n/server";
import { baseUrl } from "@/lib/workspace/context";
import { and, eq, inArray, isNull, or, sql, lte } from "drizzle-orm";
import { db, type Tx } from "@/db";
import { campaigns, contacts, flows, links, sends, suppressions, topicOptouts } from "@/db/schema";
import { campaignRecipientsWhere, countCampaignRecipients } from "./audience";
import { assignVariants, decideAt, decideIfDue, releasedSql, testing } from "./ab";
import { AB_MIN_RECIPIENTS, senderMissing } from "./service";
import { textCredentials, quietUntil, quietZone } from "@/lib/channels/settings";
import { sendText, STOPPED } from "@/lib/channels/twilio";
import { setStatus } from "@/lib/contacts/service";
import { addSuppression } from "@/lib/contacts/suppression";
import { mayGetOrderEmail, withdrawByPhone } from "@/lib/channels/consent";
import { applyMerge, couponEnds, fillProductLink, usesProduct } from "@/lib/email/merge";
import { feedsIn } from "@/lib/email/feed";
import { reviewsIn } from "@/lib/reviews/email";
import { accountFor } from "@/lib/hub/session";
import { asksForReview, usesOrder } from "@/lib/email/order";
import { blocksFor, isPersonal } from "@/lib/email/personal";
import { productFinder, type Who } from "@/lib/shop/personal";
import { codeFor, ensureCoupon } from "./coupons";
import { ShopError } from "@/lib/shop/types";
import { dropHoldouts, holdBack } from "./holdout";
import { heldOf } from "./holdout-types";
import { hadEmailLately, limitReason, momentFor, sendingRules, warmupToday } from "./timing";
import { extractLinks, prepareForRecipient } from "@/lib/email/tracking";
import { hasAddress, NO_ADDRESS } from "./preflight";
import { getActiveProvider } from "@/lib/providers";
import { dropWaiting, enqueue, JOBS } from "@/lib/queue";
import { emit } from "@/lib/events/emit";
import { isStopping } from "@/lib/stopping";
import { ALREADY_SENT, blocksOfB, FLOW_EMAIL, campaignHtml, getCampaign, keepPosts, NO_PROVIDER, toCampaign, WAITING, type Campaign } from "./service";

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
export const REQUEST_CHANGED = m("This request changed since you opened it. Look at it again before you approve.");
export const PEOPLE_CHANGED = m("The people who would get this changed since you opened it. Look at it again before you approve.");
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
async function freeze(tx: Tx, c: Campaign, from: From, seen?: Seen, byOwner = false): Promise<number | null> {
  const [claimed] = await tx
    .update(campaigns)
    .set({ status: "sending", startedAt: new Date() })
    .where(claimWhere(c.id, from, seen))
    .returning({ id: campaigns.id });
  if (!claimed) return null;
  // On schedule, people's own times count from the scheduled moment, so a worker that is late does not move anyone to the next day.
  const start = byOwner ? new Date() : (c.scheduledAt ?? new Date());
  if (c.recipientsFixedAt) {
    // The owner may have put links in since.
    await recordLinks(tx, c);
    // The owner may have changed the share held back or the A/B test since. Nothing has gone out yet, so the test group is drawn
    // again from whoever is on the list now.
    await tx.update(sends).set({ variant: null }).where(and(eq(sends.campaignId, c.id), sql`${sends.variant} is not null`));
    await holdBack(tx, c);
    await assignVariants(tx, c);
    // The owner may have changed when people get it since, or starts it earlier, and some may be back on the list because fewer are
    // held back now: everyone's time is worked out again.
    await retime(tx, c, start);
    const [n] = await tx.select({ n: sql<number>`count(*)::int` }).from(sends).where(eq(sends.campaignId, c.id));
    return n.n;
  }
  const { matched, held } = await fixRecipients(tx, c, start);
  return checkPeople(matched, seen) - held;
}

/** A text, and an A/B test, goes to everyone at the same moment. */
const timed = (c: Campaign): Campaign => (isText(c) || testing(c) ? { ...c, sendTime: "once" } : c);

async function retime(tx: Tx, c: Campaign, start: Date): Promise<void> {
  const { joins, moment } = await momentFor(timed(c), start);
  await tx.execute(
    sql`update sends set next_attempt_at = t.at
        from (select ${contacts.id} as id, ${moment} as at from ${contacts} ${joins} where exists (select 1 from sends x where x.campaign_id = ${c.id} and x.contact_id = ${contacts.id})) t
        where sends.campaign_id = ${c.id} and sends.contact_id = t.id and sends.status = 'queued' and sends.attempts = 0`,
  );
}

/** The links of the email as it is now, for click tracking. */
async function recordLinks(tx: Tx, c: Campaign): Promise<void> {
  if (isText(c)) return;
  const other = blocksOfB(c);
  const urls = [...new Set([...extractLinks(await campaignHtml(c, { blocks: "shared" })), ...(other ? extractLinks(await campaignHtml({ ...c, blocks: other }, { blocks: "shared" })) : [])])];
  if (urls.length) await tx.insert(links).values(urls.map((url) => ({ campaignId: c.id, url }))).onConflictDoNothing();
}

/**
 * The owner chose other people for a schedule whose list was fixed at approval. The list is made again now, not left for the moment
 * of sending: it stays the exact people the owner meant, and nobody added afterwards, by an agent perhaps, is included.
 */
export async function listAgain(tx: Tx, c: Campaign): Promise<void> {
  await tx.delete(sends).where(eq(sends.campaignId, c.id));
  await dropHoldouts(tx, c.id);
  await fixRecipients(tx, c, c.scheduledAt ?? new Date());
}

/**
 * Writes the recipient list and the tracked links. After this, nobody new joins the campaign. `start` is when sending begins.
 * `held` of those who matched get nothing, to compare with.
 */
async function fixRecipients(tx: Tx, c: Campaign, start: Date): Promise<{ matched: number; held: number }> {
  await recordLinks(tx, c);
  const { joins, moment } = await momentFor(timed(c), start);
  const who = await campaignRecipientsWhere(c);
  // A text goes once to each number: the contact added first stands for everyone who shares it.
  const res = isText(c)
    ? await tx.execute(
        sql`insert into sends (campaign_id, contact_id, email, phone)
            select distinct on (${contacts.phone}) ${c.id}, ${contacts.id}, ${contacts.email}, ${contacts.phone} from ${contacts}
            where ${who}
            order by ${contacts.phone}, ${contacts.createdAt}, ${contacts.id}
            on conflict do nothing`,
      )
    : await tx.execute(
        sql`insert into sends (campaign_id, contact_id, email, next_attempt_at)
            select ${c.id}, ${contacts.id}, ${contacts.email}, ${moment} from ${contacts} ${joins}
            where ${who}
            on conflict do nothing`,
      );
  const held = await holdBack(tx, c);
  await assignVariants(tx, c);
  return { matched: res.rowCount ?? 0, held };
}

/** Everything that must be true before a campaign can go out. Returns the recipient count, or why not. */
export async function checkReady(c: Campaign | null, from: From, at?: Date): Promise<{ ok: true; recipients: number } | { ok: false; error: string }> {
  if (!c) return { ok: false, error: m("This campaign no longer exists.") };
  if (c.flowId) return { ok: false, error: FLOW_EMAIL };
  if (!from.includes(c.status as From[number])) return { ok: false, error: c.status === "awaiting_approval" ? WAITING : ALREADY_SENT };
  if (isText(c)) {
    if (!c.text.trim()) return { ok: false, error: m("Write the message first.") };
    const creds = await textCredentials();
    if (!creds) return { ok: false, error: m("Connect Twilio in Settings first.") };
    if (!(c.channel === "sms" ? creds.smsFrom : creds.whatsappFrom)) return { ok: false, error: senderMissing(c.channel) };
  } else {
    if (!(await getActiveProvider())) return { ok: false, error: NO_PROVIDER };
    if (!c.subject.trim()) return { ok: false, error: m("Add a subject line.") };
    if (!(await hasAddress())) return { ok: false, error: NO_ADDRESS };
  }
  const recipients = await countCampaignRecipients(c);
  if (recipients === 0) return { ok: false, error: m("Nobody matches. Choose who gets this campaign.") };
  if (testing(c)) {
    if (c.sendTime !== "once") return { ok: false, error: m("An A/B test compares people who get the email at the same time. Turn the test off, or send to everyone at once.") };
    if (!c.abTest.subjectB.trim()) return { ok: false, error: m("Write the second subject line for the A/B test.") };
    if (recipients - heldOf(recipients, c.holdoutPercent) < AB_MIN_RECIPIENTS) return { ok: false, error: `An A/B test needs at least ${AB_MIN_RECIPIENTS} people. Turn the test off, or choose more people.` };
  }
  if (at && at.getTime() <= Date.now()) return { ok: false, error: m("Choose a time in the future.") };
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
  // The blog posts in it are the ones seen now.
  const kept = await keepPosts(c);
  if (kept.error) return { ok: false, error: kept.error };
  c.posts = kept.campaign.posts;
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
      // A list and times fixed for an earlier date do not fit the new one.
      if (c.recipientsFixedAt) {
        await tx.delete(sends).where(eq(sends.campaignId, id));
        await dropHoldouts(tx, id);
      }
      // Without fixRecipientsNow, recipients are fixed when the job fires, so people who join before then are included.
      if (!opts.fixRecipientsNow) return counted - heldOf(counted, c.holdoutPercent);
      const { matched, held } = await fixRecipients(tx, c, at);
      return checkPeople(matched, seen) - held;
    });
    if (recipients === null) return { ok: false, error: lost };
    await enqueueSend(id, at);
    return { ok: true, recipients };
  }

  const frozen = await db.transaction((tx) => freeze(tx, c, from, seen, true));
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
    if (row) await tx.update(sends).set({ status: "skipped", claimedAt: null, error: null }).where(and(eq(sends.campaignId, id), inArray(sends.status, ["queued", "sending"])));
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
    if (row) {
      await tx.delete(sends).where(eq(sends.campaignId, id));
      await dropHoldouts(tx, id);
    }
  });
  await dropWaiting(JOBS.sendCampaign, id).catch((e) => console.error("[send] could not remove the scheduled job", id, e));
}

/** The provider's answer often quotes the address or number, so it is not kept when the contact was deleted while it came in. */
const ifHere = (error: string) => sql`case when ${sends.contactId} is not null then ${error}::text end`;

type Claimed = { id: string; contact_id: string | null; email: string; attempts: number; variant: string | null; phone: string | null; entry_key: string };

async function claimBatch(campaignId: string, most = BATCH): Promise<Claimed[]> {
  const res = await db.execute<Claimed>(
    sql`update sends set status = 'sending', claimed_at = now()
        where id in (
          select id from sends
          where campaign_id = ${campaignId} and status = 'queued' and (next_attempt_at is null or next_attempt_at <= now())
            and ${releasedSql(campaignId)}
          order by (variant is null), created_at, id
          for update skip locked
          limit ${Math.min(BATCH, most)}
        )
        returning id, contact_id, email, attempts, variant, phone, entry_key`,
  );
  return res.rows;
}

async function stillQuiet(campaignId: string, contactId: string): Promise<boolean> {
  const [r] = await db.select({ id: sends.id }).from(sends).where(and(eq(sends.campaignId, campaignId), eq(sends.contactId, contactId), isNull(sends.firstOpenedAt), isNull(sends.firstClickedAt))).limit(1);
  return !!r;
}

/** Someone's turn has come. */
async function anyReady(campaignId: string): Promise<boolean> {
  const r = await db.execute(sql`select 1 from sends where campaign_id = ${campaignId} and status = 'queued' and ${releasedSql(campaignId)} and (next_attempt_at is null or next_attempt_at <= now()) limit 1`);
  return r.rows.length > 0;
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
    const due = Number(r.held) > 0 && c && testing(c) && !c.abWinner ? ((await decideAt(c)) ?? new Date(Date.now() + 60_000)) : null;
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
  if (isStopping()) return; // the next worker's minute round queues it again
  let c = await getCampaign(id);
  if (!c) return;

  if (c.status === "scheduled") {
    // The owner may cancel, move or change it at this very moment. What counts is the campaign as it is once nobody else can touch it.
    const later = await db.transaction(async (tx) => {
      const [row] = await tx.select().from(campaigns).where(eq(campaigns.id, id)).for("update");
      if (row?.status !== "scheduled") return null;
      if (row.scheduledAt && row.scheduledAt.getTime() > Date.now()) return row.scheduledAt;
      await freeze(tx, toCampaign(row), ["scheduled"]);
      return null;
    });
    if (later) return enqueueSend(id, later);
    c = await getCampaign(id);
  }
  if (c?.status !== "sending") return;
  if (testing(c) && !c.abWinner && (await decideIfDue(c))) c = (await getCampaign(id))!;
  if (isText(c)) return textLoop(c, opts, sleep);

  const active = await getActiveProvider({ keepOpen: true });
  if (!active) {
    // Nothing can go out. Pause, so the owner sees it and can resume after connecting a provider.
    return pauseCampaign(id, m("No mail provider is connected."));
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

const NOT_MADE = m("Inboxmill could not put the message together.");
/** The shop's own words when it did not make someone's discount code. */
const whyNot = (e: unknown) => (e instanceof ShopError ? e.message : NOT_MADE);
const stoppedBy = (e: unknown) => (e instanceof ShopError ? `Stopped after ${MAX_FAILURES_IN_A_ROW} failures in a row. Last error: ${e.message}` : `Stopped after ${MAX_FAILURES_IN_A_ROW} failures in a row. ${NOT_MADE}`);
/** A message that could not be put together was not sent: the person is tried again like after any other failure. */
async function unmade(row: Claimed, e: unknown): Promise<void> {
  console.error("[send] could not make the message", row.id, e);
  const attempts = row.attempts + 1;
  const error = whyNot(e);
  await db
    .update(sends)
    .set(attempts >= MAX_ATTEMPTS ? { status: "failed", attempts, error } : { status: "queued", attempts, error, nextAttemptAt: new Date(Date.now() + RETRY_MINUTES[attempts - 1] * 60_000), claimedAt: null })
    .where(and(eq(sends.id, row.id), eq(sends.status, "sending")));
}

async function sendLoop(
  campaign: Campaign,
  active: NonNullable<Awaited<ReturnType<typeof getActiveProvider>>>,
  opts: { maxBatches?: number; maxMs?: number; now?: () => Date },
  sleep: (ms: number) => Promise<void>,
): Promise<void> {
  const clock = opts.now ?? (() => new Date());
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
  const otherBlocks = blocksOfB(c);
  const transactional = !!c.flowId && !!(await db.select({ on: flows.transactional }).from(flows).where(eq(flows.id, c.flowId)))[0]?.on;
  /** A flow's emails are awaited by the person: they go out whatever the message limit or the warm-up says, and count towards both. */
  const limitHours = c.flowId || c.ignoreLimit ? null : (await sendingRules()).limitHours;
  /** What each version of the email says. B may have its own preview text, which is part of the HTML. */
  const version = (variant: string | null) => {
    const v = variant ?? (testing(c) ? c.abWinner : null);
    return v === "b" && testing(c) ? { subject: c.abTest.subjectB, previewText: c.abTest.previewTextB.trim() ? c.abTest.previewTextB : c.previewText, blocks: otherBlocks ?? c.blocks } : { subject: c.subject, previewText: c.previewText, blocks: c.blocks };
  };
  const personal = c.mode === "blocks" && isPersonal([...c.blocks, ...(otherBlocks ?? [])]);
  /** A flow's email shows the newest blog posts and reviews as they are now, whose addresses nobody knew when the flow was turned on. */
  const live = !!c.flowId && c.mode === "blocks" && (feedsIn(c.blocks).length > 0 || reviewsIn(c.blocks).length > 0);
  // The words Inboxmill adds to each email (the footer, prices) are in the customer language, read once for the run.
  const [locale, footer, zone] = [await customerLocale(), await customerT(), await quietZone()];
  const finder = productFinder(new Date(), locale);
  /** Emails already rendered: the same blocks and words give the same HTML. */
  const rendered = new Map<string, string>();
  const htmlOf = async ({ previewText, blocks: own }: { previewText: string; blocks: Campaign["blocks"] }, who: Who, codeEnds: Date | null): Promise<string> => {
    const blocks = personal ? await blocksFor(own, who, finder, { codeEnds }) : own;
    const key = personal || otherBlocks ? JSON.stringify([previewText, blocks]) : previewText;
    const hit = rendered.get(key);
    if (hit !== undefined) return hit;
    const html = await campaignHtml({ ...c, previewText }, { blocks, locale });
    if (rendered.size >= 200) rendered.clear();
    rendered.set(key, html);
    return html;
  };
  const linkIds = new Map((await db.select().from(links).where(eq(links.campaignId, id))).map((l) => [l.url, l.id]));
  const gap = 1000 / Math.max(1, active.ratePerSecond);
  const started = Date.now();

  for (let batch = 0; ; batch++) {
    if (isStopping()) return;
    if (opts.maxBatches !== undefined && batch >= opts.maxBatches) return;
    if (opts.maxMs !== undefined && Date.now() - started > opts.maxMs) return enqueueSend(id);
    const [now] = await db.select({ status: campaigns.status }).from(campaigns).where(eq(campaigns.id, id));
    if (now?.status !== "sending") return;

    const warmup = c.flowId ? null : await warmupToday(clock());
    if (warmup?.left === 0) {
      if (!(await anyReady(id))) return finishOrWait(id);
      if (timed(c).sendTime === "once") return enqueueSend(id, warmup.nextDay);
      // Their hour comes round again tomorrow. Someone sent to again has no hour: they go when the day begins.
      await db
        .update(sends)
        .set({ nextAttemptAt: sql`coalesce(${sends.nextAttemptAt} + interval '1 day', ${warmup.nextDay.toISOString()}::timestamptz)` })
        .where(and(eq(sends.campaignId, id), eq(sends.status, "queued"), or(isNull(sends.nextAttemptAt), lte(sends.nextAttemptAt, clock()))));
      return finishOrWait(id);
    }
    const rows = await claimBatch(id, warmup?.left);
    if (rows.length === 0) return finishOrWait(id);
    // Another run may have picked the A/B winner since this one started.
    if (testing(c) && !c.abWinner) c = (await getCampaign(id)) ?? c;

    for (const [at, row] of rows.entries()) {
      if (isStopping()) return release("queued", rows.slice(at));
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
      const [blocked] = await db.select({ reason: suppressions.reason }).from(suppressions).where(eq(suppressions.email, row.email));
      if (!contact || (transactional ? !mayGetOrderEmail(contact.status, blocked?.reason) : contact.status !== "subscribed" || blocked || (await saidNo(c, row.contact_id)))) {
        await db.update(sends).set({ status: "skipped", error: null }).where(mine);
        continue;
      }

      // The list was fixed a while ago, and they have opened the first one since.
      if (c.resendOf && !(await stillQuiet(c.resendOf, row.contact_id!))) {
        await db.update(sends).set({ status: "skipped", error: m("Opened the earlier email before this one went out.") }).where(mine);
        continue;
      }
      if (limitHours && (await hadEmailLately(row.contact_id!, c, limitHours, clock()))) {
        await db.update(sends).set({ status: "skipped", error: limitReason(limitHours) }).where(mine);
        continue;
      }

      const who: Who = { contactId: row.contact_id!, entryKey: row.entry_key };
      const v = version(row.variant);
      let email: ReturnType<typeof prepareForRecipient>;
      try {
        const about = /^(stock|price|refill|wish|wishlow):/.test(row.entry_key);
        let product = about ? await finder.subject(who) : null;
        if (about && !product) {
          // "It is back" or "it costs less", about something that sold out or was withdrawn since.
          await db.update(sends).set({ status: "skipped", error: m("The product can no longer be bought.") }).where(mine);
          continue;
        }
        let order = row.entry_key.startsWith("order:") ? await finder.order(who) : null;
        if (row.entry_key.startsWith("order:") && !order) {
          await db.update(sends).set({ status: "skipped", error: m("The shop removed the order.") }).where(mine);
          continue;
        }
        if (order && !order.toReview.length && asksForReview(v.subject, c.mode === "html" ? c.html : JSON.stringify(v.blocks))) {
          await db.update(sends).set({ status: "skipped", error: m("There is nothing in this order left to review.") }).where(mine);
          continue;
        }
        // Only now that they do get it: a code of their own starts to run when it is made.
        const code = await codeFor(c, who);
        let html = await htmlOf(v, who, code.expiresAt);
        if (!about && usesProduct(v.subject, html)) product = await finder.subject(who);
        if (!order && usesOrder(v.subject, html)) order = await finder.order(who);
        const linked = fillProductLink(html, product?.url);
        const changed = linked !== html;
        html = linked;
        if (personal || changed || live) await addLinks(id, html, linkIds);
        email = prepareForRecipient({
          base: await baseUrl(),
          t: footer,
          subject: v.subject,
          html,
          contact: { email: contact.email, firstName: contact.firstName, lastName: contact.lastName, fields: (contact.fields ?? {}) as Record<string, string>, coupon: code.code, couponExpires: code.expiresAt && couponEnds(code.expiresAt, locale, zone), product, order, account: await accountFor(row.contact_id!, v.subject, html) },
          transactional,
          sendId: row.id,
          linkIds,
        });
      } catch (e) {
        // Nothing was handed over. This person is tried again later, and the others are not held up.
        await unmade(row, e);
        if (++failuresInARow >= MAX_FAILURES_IN_A_ROW) return stop(stoppedBy(e), rows.slice(at + 1));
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
        await db.update(sends).set({ status: "unconfirmed", error: ifHere(result.error) }).where(handed);
      } else if (result.scope === "account") {
        // Not this person's fault: put them back untouched and stop until the owner has fixed the provider.
        await db.update(sends).set({ status: "queued", error: ifHere(result.error), claimedAt: null, handedAt: null }).where(handed);
        return stop(`Your mail provider refused to send: ${result.error}`, rows.slice(at + 1));
      } else if (result.permanent && result.recipient) {
        // The mail server says there is no such mailbox. Trying it again in every campaign harms the sending address.
        await db.update(sends).set({ status: "bounced", sentAt: new Date(), error: ifHere(result.error) }).where(handed);
        await addSuppression(row.email, "bounced", id);
        // Not when they have a new address by now. The contact can also be deleted by now; the others must not wait for that.
        if (contact.email === row.email) await setStatus(row.contact_id!, "bounced", { campaignId: id }).catch((e) => console.error("[send] could not mark the contact as bounced", row.id, e instanceof Error ? e.message : e));
      } else if (result.permanent) {
        await db.update(sends).set({ status: "failed", error: ifHere(result.error) }).where(handed);
      } else {
        const attempts = row.attempts + 1;
        if (attempts >= MAX_ATTEMPTS) await db.update(sends).set({ status: "failed", attempts, error: ifHere(result.error) }).where(handed);
        else
          await db
            .update(sends)
            .set({ status: "queued", attempts, error: ifHere(result.error), nextAttemptAt: new Date(Date.now() + RETRY_MINUTES[attempts - 1] * 60_000), claimedAt: null, handedAt: null })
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
  if (!creds || !(c.channel === "sms" ? creds.smsFrom : creds.whatsappFrom)) return pauseCampaign(id, creds ? senderMissing(c.channel) : m("Twilio is not connected."));
  const zone = await quietZone();
  const consent = c.channel === "sms" ? contacts.smsConsentAt : contacts.whatsappConsentAt;
  const started = Date.now();
  const locale = await customerLocale();
  const finder = productFinder(new Date(), locale);
  const aboutProduct = usesProduct(c.text);
  let failuresInARow = 0;

  for (let batch = 0; ; batch++) {
    if (isStopping()) return;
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
      if (isStopping()) return void (await back(rows.slice(at)));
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
        await db.update(sends).set({ status: "skipped", error: null }).where(mine);
        continue;
      }
      let body: string;
      try {
        const code = await codeFor(c, { contactId: row.contact_id!, entryKey: row.entry_key });
        body = applyMerge(c.text, { email: person.email, firstName: person.firstName, lastName: person.lastName, fields: (person.fields ?? {}) as Record<string, string>, coupon: code.code, couponExpires: code.expiresAt && couponEnds(code.expiresAt, locale, zone), product: aboutProduct ? await finder.subject({ contactId: row.contact_id!, entryKey: row.entry_key }) : null, order: usesOrder(c.text) ? await finder.order({ contactId: row.contact_id!, entryKey: row.entry_key }) : null, account: await accountFor(row.contact_id!, c.text) }, "none");
      } catch (e) {
        await unmade(row, e);
        if (++failuresInARow >= MAX_FAILURES_IN_A_ROW) {
          await back(rows.slice(at + 1));
          return pauseCampaign(id, stoppedBy(e));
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
        if (attempts >= MAX_ATTEMPTS) await db.update(sends).set({ status: "failed", attempts, error: ifHere(r.error) }).where(handed);
        else
          await db
            .update(sends)
            .set({ status: "queued", attempts, error: ifHere(r.error), nextAttemptAt: new Date(Date.now() + RETRY_MINUTES[attempts - 1] * 60_000), claimedAt: null, handedAt: null })
            .where(handed);
      } else if (r.error === "Could not reach Twilio.") {
        // It may have gone out. Never send again without the owner asking.
        await db.update(sends).set({ status: "unconfirmed", error: ifHere(r.error) }).where(handed);
      } else if (/refused the Account SID/.test(r.error)) {
        await db.update(sends).set({ status: "queued", error: ifHere(r.error), claimedAt: null, handedAt: null }).where(handed);
        await back(rows.slice(at + 1));
        return pauseCampaign(id, `${r.error} Check Twilio in Settings, then resume.`);
      } else {
        await db.update(sends).set({ status: "failed", error: ifHere(r.error) }).where(handed);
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
