// Ad audiences: a saved filter kept in step with a list in an ad account. Only subscribed people are sent,
// as hashed emails. Each audience is approved by the owner; an agent can only ask.
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db, type Tx } from "@/db";
import { adAudienceMembers, adAudiences, agentKeys, approvals, contacts } from "@/db/schema";
import { approve, decline, fingerprint, openApproval, requestApproval } from "@/lib/approvals";
import { recordAudit, type Actor } from "@/lib/audit";
import { ServiceError } from "@/lib/connectors/http";
import { getConnection, secretOf } from "@/lib/connectors/store";
import { countRecipients, freezeFilter, parseFrozenFilter, recipientsWhere } from "@/lib/contacts/filter";
import { getSavedFilter } from "@/lib/contacts/saved-filters";
import { enqueue, JOBS } from "@/lib/queue";
import { googleClient } from "./google";
import { metaClient } from "./meta";
import { isPlatform, PLATFORMS, type AdsClient, type Platform } from "./types";
import { m } from "@/lib/i18n/translate";

export type AdAudience = typeof adAudiences.$inferSelect;
type R = { ok: true } | { ok: false; error: string };
export const AUDIENCE_APPROVAL = "ad_audience";
/** The networks show ads to a list only once it holds this many people they could match. */
export const SMALLEST = 100;

/** The ad account connected for a network, as it is stored on audiences, and its name for screens. */
export async function adAccount(platform: Platform): Promise<{ account: string; name: string } | null> {
  const c = await getConnection(PLATFORMS[platform].kind);
  if (!c) return null;
  const cfg = c.config as Record<string, string>;
  return platform === "meta" ? { account: cfg.ad_account, name: cfg.account_name || cfg.ad_account } : { account: cfg.customer_id, name: cfg.customer_id.replace(/^(\d{3})(\d{3})(\d{4})$/, "$1-$2-$3") };
}

async function clientFor(platform: Platform): Promise<AdsClient | null> {
  const c = await getConnection(PLATFORMS[platform].kind);
  if (!c) return null;
  const cfg = c.config as Record<string, string>;
  return platform === "meta" ? metaClient(cfg.ad_account, secretOf(c)) : googleClient(cfg.customer_id, secretOf(c));
}

export const listAudiences = (): Promise<AdAudience[]> => db.select().from(adAudiences).orderBy(desc(adAudiences.createdAt));
export const getAudience = async (id: string): Promise<AdAudience | null> => (await db.select().from(adAudiences).where(eq(adAudiences.id, id)))[0] ?? null;

/** Everything the owner must have seen to approve one. */
export const audienceSnapshot = (a: Pick<AdAudience, "platform" | "account" | "name" | "filter">) => ({ platform: a.platform, account: a.account, name: a.name, filter: a.filter });
export const audienceHash = (a: AdAudience) => fingerprint(audienceSnapshot(a));

export const audienceInput = z.object({
  platform: z.enum(["meta", "google"]),
  name: z.string().trim().min(1, m("Give the audience a name.")).max(100),
  savedFilterId: z.uuid(m("Choose a saved filter.")),
  /** The fingerprint of the saved filter as the owner's dialog showed it. */
  seenFilter: z.string().max(100).optional(),
  /** Google: the owner confirms the people agreed to ads and accepts the Customer Match terms. */
  confirmed: z.boolean().optional(),
});

/** The saved filter with the segments it leads to written in: an audience sends who was approved, whatever happens to those later. */
async function frozenFilter(id: string) {
  const saved = await getSavedFilter(id);
  return saved && { ...saved, filter: await freezeFilter(saved.filter) };
}

const FILTER_CHANGED = m("The saved filter changed after you opened this. Look at it again.");
export const MUST_CONFIRM = m("Confirm that these people agreed to ads from you and that you accept Google's Customer Match terms.");

type Made = { ok: true; id: string } | { ok: false; error: string };

/** Makes an audience. The owner's is approved by making it and is sent at once; an agent's waits for the owner. */
export async function createAudience(raw: z.input<typeof audienceInput>, actor: Actor, keyId?: string): Promise<Made> {
  const parsed = audienceInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0].message };
  const i = parsed.data;
  const acc = await adAccount(i.platform);
  if (!acc) return { ok: false, error: i.platform === "meta" ? m("Connect Meta (Facebook and Instagram) in Settings first.") : m("Connect Google Ads in Settings first.") };
  const saved = await frozenFilter(i.savedFilterId);
  if (!saved) return { ok: false, error: m("That saved filter is gone.") };
  const values = { platform: i.platform, name: i.name, savedFilterId: saved.id, filter: saved.filter, account: acc.account };
  if (!keyId) {
    // The owner sends exactly the filter they were shown, and for Google says so for the people in it.
    if (i.seenFilter !== fingerprint(saved.filter)) return { ok: false, error: FILTER_CHANGED };
    if (i.platform === "google" && !i.confirmed) return { ok: false, error: MUST_CONFIRM };
    const [a] = await db.insert(adAudiences).values({ ...values, status: "active", confirmedAt: i.platform === "google" ? new Date() : null }).returning();
    await recordAudit(actor, "ad_audience.made", a.id, `${i.name} in ${PLATFORMS[i.platform].label}`);
    await queueSync(a.id);
    return { ok: true, id: a.id };
  }
  // An agent cannot confirm anything for the owner: that waits for the owner's approval.
  const people = await countRecipients(saved.filter);
  return db.transaction(async (tx): Promise<Made> => {
    const [key] = await tx.select({ revokedAt: agentKeys.revokedAt }).from(agentKeys).where(eq(agentKeys.id, keyId)).for("share");
    if (!key || key.revokedAt) return { ok: false, error: m("This key was revoked.") };
    const [a] = await tx.insert(adAudiences).values({ ...values, status: "awaiting_approval", createdByKeyId: keyId }).returning();
    await requestApproval({ kind: AUDIENCE_APPROVAL, subjectId: a.id, summary: `Send ${people} subscribed people from "${saved.name}" to ${PLATFORMS[i.platform].label} as "${i.name}"`, seen: audienceSnapshot(a), keyId }, tx);
    return { ok: true, id: a.id };
  });
}

/** False when the queue could not take it; the nightly round tries again. */
export async function queueSync(id: string): Promise<boolean> {
  try {
    await enqueue(JOBS.adsSync, { id }, { singletonKey: id });
    return true;
  } catch (e) {
    console.error("[ads] could not queue a sync:", e instanceof Error ? e.message : e);
    return false;
  }
}

/** The owner says yes to an agent's audience, as their screen showed it. */
export async function approveAudience(id: string, seenHash: string, actor: Actor, confirmed = false): Promise<R> {
  const a = await getAudience(id);
  if (a?.status !== "awaiting_approval") return { ok: false, error: m("This is no longer waiting.") };
  if (a.platform === "google" && !confirmed) return { ok: false, error: MUST_CONFIRM };
  const req = await openApproval(AUDIENCE_APPROVAL, id);
  if (!req) return { ok: false, error: m("This is no longer waiting.") };
  const r = await approve(req.id, {
    seenHash,
    current: audienceSnapshot(a),
    actor,
    apply: async () => {
      const done = await db.update(adAudiences).set({ status: "active", confirmedAt: a.platform === "google" ? new Date() : null }).where(and(eq(adAudiences.id, id), eq(adAudiences.status, "awaiting_approval"))).returning({ id: adAudiences.id });
      return done.length ? { ok: true } : { ok: false, error: m("This is no longer waiting.") };
    },
  });
  if (!r.ok) return r;
  await recordAudit(actor, "ad_audience.approved", id, a.name);
  await queueSync(id);
  return { ok: true };
}

export async function declineAudience(id: string, reason: string, actor: Actor): Promise<R> {
  const req = await openApproval(AUDIENCE_APPROVAL, id);
  if (req && !(await decline(req.id, reason, actor))) return { ok: false, error: m("This is no longer waiting.") };
  const rows = await db.update(adAudiences).set({ status: "declined", lastError: reason.trim().slice(0, 500) || null }).where(and(eq(adAudiences.id, id), eq(adAudiences.status, "awaiting_approval"))).returning({ id: adAudiences.id });
  return rows.length ? { ok: true } : { ok: false, error: m("This is no longer waiting.") };
}

/** Pausing stops the nightly syncs; the list stays as it is in the ad account. */
export async function setPaused(id: string, paused: boolean, actor: Actor): Promise<R> {
  const rows = await db.update(adAudiences).set({ status: paused ? "paused" : "active" }).where(and(eq(adAudiences.id, id), eq(adAudiences.status, paused ? "active" : "paused"))).returning({ name: adAudiences.name });
  if (!rows.length) return { ok: false, error: paused ? m("This audience is not syncing.") : m("This audience is not paused.") };
  await recordAudit(actor, paused ? "ad_audience.paused" : "ad_audience.resumed", id, rows[0].name);
  if (!paused) await queueSync(id);
  return { ok: true };
}

/** Takes the saved filter's new version, as the owner's screen showed it. The owner's own action: it changes who is sent. */
export async function takeSavedFilter(id: string, seenFilter: string, actor: Actor): Promise<R> {
  const a = await getAudience(id);
  if (!a || (a.status !== "active" && a.status !== "paused")) return { ok: false, error: m("This audience cannot change now.") };
  const saved = a.savedFilterId ? await frozenFilter(a.savedFilterId) : null;
  if (!saved) return { ok: false, error: m("Its saved filter was deleted.") };
  if (seenFilter !== fingerprint(saved.filter)) return { ok: false, error: FILTER_CHANGED };
  const rows = await db.update(adAudiences).set({ filter: saved.filter }).where(and(eq(adAudiences.id, id), inArray(adAudiences.status, ["active", "paused"]))).returning({ id: adAudiences.id });
  if (!rows.length) return { ok: false, error: m("This audience cannot change now.") };
  await recordAudit(actor, "ad_audience.filter", id, `${a.name} now follows "${saved.name}" as it is`);
  if (a.status === "active") await queueSync(id);
  return { ok: true };
}

/** Inboxmill stops keeping it in step. The list stays in the ad account, as it was last sent. */
export async function deleteAudience(id: string, actor: Actor): Promise<R> {
  // One that waits for approval is declined instead, so its request never points at nothing.
  const rows = await db.delete(adAudiences).where(and(eq(adAudiences.id, id), inArray(adAudiences.status, ["active", "paused", "declined"]))).returning({ name: adAudiences.name });
  if (!rows.length) return { ok: false, error: m("This audience is gone.") };
  await recordAudit(actor, "ad_audience.deleted", id, rows[0].name);
  return { ok: true };
}

/** The saved filter it came from, when it now says something else than what is sent. */
export async function newerFilter(a: AdAudience): Promise<{ filter: ReturnType<typeof parseFrozenFilter>; hash: string; people: number } | null> {
  const saved = a.savedFilterId ? await frozenFilter(a.savedFilterId) : null;
  if (!saved || fingerprint(saved.filter) === fingerprint(parseFrozenFilter(a.filter))) return null;
  return { filter: saved.filter, hash: fingerprint(saved.filter), people: await countRecipients(saved.filter) };
}
export const filterChanged = async (a: AdAudience): Promise<boolean> => !!(await newerFilter(a));

/** Who is in it now: the hashed emails of the subscribed people its filter matches. */
async function currentHashes(a: AdAudience, hash: (email: string) => string): Promise<Set<string>> {
  const out = new Set<string>();
  const where = await recipientsWhere(parseFrozenFilter(a.filter));
  let after = "";
  for (;;) {
    const rows = await db.select({ id: contacts.id, email: contacts.email }).from(contacts).where(and(where, gt(contacts.id, after || "00000000-0000-0000-0000-000000000000"))).orderBy(asc(contacts.id)).limit(5000);
    for (const r of rows) out.add(hash(r.email));
    if (rows.length < 5000) return out;
    after = rows[rows.length - 1].id;
  }
}

async function knownHashes(id: string): Promise<Set<string>> {
  const out = new Set<string>();
  let after = "";
  for (;;) {
    const rows = await db
      .select({ hash: adAudienceMembers.hash })
      .from(adAudienceMembers)
      .where(and(eq(adAudienceMembers.audienceId, id), eq(adAudienceMembers.removing, false), gt(adAudienceMembers.hash, after)))
      .orderBy(asc(adAudienceMembers.hash))
      .limit(20_000);
    for (const r of rows) out.add(r.hash);
    if (rows.length < 20_000) return out;
    after = rows[rows.length - 1].hash;
  }
}

/** Hashes of members that pass `where`, read in pages. */
async function membersWhere(id: string, where: SQL): Promise<string[]> {
  const out: string[] = [];
  let after = "";
  for (;;) {
    const rows = await db.select({ hash: adAudienceMembers.hash }).from(adAudienceMembers).where(and(eq(adAudienceMembers.audienceId, id), where, gt(adAudienceMembers.hash, after))).orderBy(asc(adAudienceMembers.hash)).limit(20_000);
    out.push(...rows.map((r) => r.hash));
    if (rows.length < 20_000) return out;
    after = rows[rows.length - 1].hash;
  }
}

/** A request Google still says nothing about after this long is sent again: sending twice does no harm. */
const GIVE_UP_MS = 2 * 86400_000;

/**
 * Asks how the batches a network took earlier turned out. A failed addition is forgotten, so it is added again;
 * a failed removal stays marked, so it is sent again; one still being worked on is left alone.
 */
async function reconcile(id: string, client: AdsClient): Promise<void> {
  if (!client.check) return;
  const pending = await db
    .select({ requestId: adAudienceMembers.requestId, removing: adAudienceMembers.removing, sentAt: sql<Date>`min(${adAudienceMembers.sentAt})`.mapWith((v) => new Date(v)) })
    .from(adAudienceMembers)
    .where(and(eq(adAudienceMembers.audienceId, id), isNotNull(adAudienceMembers.requestId)))
    .groupBy(adAudienceMembers.requestId, adAudienceMembers.removing);
  for (const p of pending) {
    let state: "done" | "failed" | "waiting";
    try {
      state = await client.check(p.requestId!);
    } catch (e) {
      if (!(e instanceof ServiceError)) throw e;
      // Google no longer knows the request: send it again to be sure.
      state = e.status === 404 ? "failed" : "waiting";
    }
    if (state === "waiting" && Date.now() - p.sentAt.getTime() > GIVE_UP_MS) state = "failed";
    if (state === "waiting") continue;
    const these = and(eq(adAudienceMembers.audienceId, id), eq(adAudienceMembers.requestId, p.requestId!), eq(adAudienceMembers.removing, p.removing));
    if (state === "done") await (p.removing ? db.delete(adAudienceMembers).where(these) : db.update(adAudienceMembers).set({ requestId: null }).where(these));
    else await (p.removing ? db.update(adAudienceMembers).set({ requestId: null }).where(these) : db.delete(adAudienceMembers).where(these));
  }
}

/** Thrown between batches when the owner paused or deleted the audience meanwhile. */
class Stopped extends Error {}
async function stillSyncing(id: string): Promise<void> {
  const [row] = await db.select({ status: adAudiences.status }).from(adAudiences).where(eq(adAudiences.id, id));
  if (row?.status !== "active") throw new Stopped();
}

const chunks = <T,>(xs: T[], n: number): T[][] => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

/**
 * Sends the difference since the last sync: who left is removed, who is new is added. What was sent is
 * written down batch by batch, so a sync that fails half way carries on from there the next time.
 */
export async function syncAudience(id: string): Promise<R> {
  const a = await getAudience(id);
  if (!a || a.status !== "active" || !isPlatform(a.platform)) return { ok: false, error: m("This audience is not syncing.") };
  if (a.platform === "google" && !a.confirmedAt) return { ok: false, error: MUST_CONFIRM };
  const fail = async (error: string): Promise<R> => {
    await db.update(adAudiences).set({ lastError: error.slice(0, 500) }).where(eq(adAudiences.id, id));
    return { ok: false, error };
  };
  const acc = await adAccount(a.platform);
  if (!acc) return fail(a.platform === "meta" ? m("Meta (Facebook and Instagram) is not connected. Connect it in Settings.") : m("Google Ads is not connected. Connect it in Settings."));
  if (acc.account !== a.account) return fail(m("A different ad account is connected now. Make the audience again for that account."));
  try {
    const client = (await clientFor(a.platform))!;
    let remoteId = a.remoteId;
    if (!remoteId) {
      // A list made before whose id was not saved (the worker stopped, the answer was lost) is found again by its mark.
      const marker = `audience ${id}`;
      remoteId = (await client.findList(marker)) ?? (await client.createList(a.name, marker));
      await db.update(adAudiences).set({ remoteId }).where(eq(adAudiences.id, id));
    }
    await reconcile(id, client);
    const now = await currentHashes(a, client.hash);
    const known = await knownHashes(id);
    // Taken out of the sets as they are compared, so the big lists are not held twice.
    const gone: string[] = [];
    for (const h of known) if (!now.has(h)) gone.push(h);
    const fresh: string[] = [];
    for (const h of now) if (!known.has(h)) fresh.push(h);
    // Removals that failed are sent again, unless the person matches again (then they are among the fresh).
    const retry = (await membersWhere(id, and(eq(adAudienceMembers.removing, true), isNull(adAudienceMembers.requestId))!)).filter((h) => !now.has(h));
    // Members the network forgets after a while are sent again before then.
    const stale = client.refreshDays
      ? (await membersWhere(id, and(eq(adAudienceMembers.removing, false), isNull(adAudienceMembers.requestId), lt(adAudienceMembers.sentAt, new Date(Date.now() - client.refreshDays * 86400_000)))!)).filter((h) => now.has(h))
      : [];
    const members = now.size;
    known.clear();
    now.clear();
    const these = (part: string[]) => and(eq(adAudienceMembers.audienceId, id), inArray(adAudienceMembers.hash, part));
    const out = [...gone, ...retry];
    if (out.length)
      await client.remove(remoteId, out, async (part, requestId) => {
        for (const small of chunks(part, 1000))
          if (requestId) await db.update(adAudienceMembers).set({ removing: true, requestId, sentAt: new Date() }).where(these(small));
          else await db.delete(adAudienceMembers).where(these(small));
        await stillSyncing(id);
      });
    // What the network took is written down first, then a pause is heeded: who leaves while paused is taken out later.
    const record = async (part: string[], requestId: string | null) => {
      try {
        for (const small of chunks(part, 1000))
          await db
            .insert(adAudienceMembers)
            .values(small.map((hash) => ({ audienceId: id, hash, requestId })))
            .onConflictDoUpdate({ target: [adAudienceMembers.audienceId, adAudienceMembers.hash], set: { removing: false, requestId, sentAt: new Date() } });
      } catch (e) {
        // Deleted meanwhile: there is nothing left to write it on.
        if (((e as { cause?: { code?: string } }).cause?.code ?? (e as { code?: string }).code) === "23503") throw new Stopped();
        throw e;
      }
      await stillSyncing(id);
    };
    if (fresh.length) await client.add(remoteId, fresh, record);
    if (stale.length) await client.add(remoteId, stale, record);
    const remote = await client.describe(remoteId).catch(() => a.remote);
    await db.update(adAudiences).set({ syncedAt: new Date(), members, added: fresh.length, removed: gone.length, remote, lastError: null }).where(eq(adAudiences.id, id));
    return { ok: true };
  } catch (e) {
    if (e instanceof Stopped) return { ok: false, error: m("Paused or deleted during the sync.") };
    if (e instanceof ServiceError) return fail(e.message);
    throw e;
  }
}

/** Once a night, every audience that syncs. */
export async function queueNightlySyncs(): Promise<void> {
  for (const a of await db.select({ id: adAudiences.id }).from(adAudiences).where(eq(adAudiences.status, "active"))) await queueSync(a.id);
}

/** An approval left half done by a stopped worker goes back to waiting, or is marked done. */
export async function recoverAudienceApprovals(): Promise<void> {
  await db.execute(sql`update approvals a set status = case when x.status = 'awaiting_approval' then 'pending' else 'approved' end from ad_audiences x
    where a.kind = ${AUDIENCE_APPROVAL} and a.status = 'applying' and x.id = a.subject_id and (x.status <> 'awaiting_approval' or a.created_at < now() - interval '5 minutes')`);
}

export async function audiencesOfRevokedKey(keyId: string, tx: Tx): Promise<void> {
  await tx
    .update(adAudiences)
    .set({ status: "declined", lastError: m("The key that asked for this was revoked.") })
    .where(and(eq(adAudiences.status, "awaiting_approval"), inArray(adAudiences.id, tx.select({ id: approvals.subjectId }).from(approvals).where(and(eq(approvals.kind, AUDIENCE_APPROVAL), eq(approvals.requestedByKeyId, keyId), eq(approvals.status, "pending"))))));
}
