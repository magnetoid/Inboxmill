// Paying Facebook or Instagram to show a post to more people. Nothing is spent until the owner confirms the figures.
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { db, type Tx } from "@/db";
import { agentKeys, approvals, socialAccounts, socialBoosts, socialPosts, socialPostTargets } from "@/db/schema";
import { approve, decline, fingerprint, openApproval, requestApproval } from "@/lib/approvals";
import { recordAudit, type Actor } from "@/lib/audit";
import { ServiceError } from "@/lib/connectors/http";
import { m } from "@/lib/i18n/translate";
import { currentProfile } from "./accounts";
import { errorCode, zernioAll, zernioCall } from "./zernio";

/** The reader's language. Loaded only when needed: the worker, which never needs it, cannot load server-only code. */
const readerT = async () => (await import("@/lib/i18n/server")).getT();

export const BOOST_APPROVAL = "social_boost";
export type Boost = typeof socialBoosts.$inferSelect;
type R = { ok: true } | { ok: false; error: string };
type Made = { ok: true; id: string } | { ok: false; error: string };
export const GOALS: Record<string, string> = { engagement: m("More reactions and comments"), traffic: m("More visits to the link"), awareness: m("More people see it"), video_views: m("More video views") };

// Only Meta can check a boost before money is spent, so only Meta boosts are offered.
const BOOSTABLE = ["facebook", "instagram"];
const DAY = 86_400_000;

export const boostInput = z.object({
  targetId: z.uuid(),
  adAccountId: z.string().min(1).max(100),
  /** In whole units of the ad account's currency. */
  budget: z.number().min(1).max(100_000),
  days: z.number().int().min(1).max(60),
  goal: z.enum(["engagement", "traffic", "awareness", "video_views"]),
  linkUrl: z.url({ protocol: /^https?$/ }).max(2000),
  countries: z.array(z.string().regex(/^[A-Za-z]{2}$/).transform((c) => c.toUpperCase())).min(1).max(30),
  ageMin: z.number().int().min(18).max(65),
  ageMax: z.number().int().min(18).max(65),
  payer: z.string().trim().min(2).max(100),
});

export type AdAccount = { id: string; name: string; currency: string };
/** The Meta ad accounts Zernio can spend from. */
export async function adAccounts(): Promise<{ ok: true; accounts: AdAccount[] } | { ok: false; error: string }> {
  try {
    const rows = await zernioAll<{ id: string; name: string | null; currency: string | null; platform: string }>("/ad-accounts", { profileId: await currentProfile(), platform: "facebook" });
    return { ok: true, accounts: rows.flatMap((a) => (a.currency ? [{ id: a.id, name: a.name ?? a.id, currency: a.currency }] : [])) };
  } catch (e) {
    if (e instanceof ServiceError) return { ok: false, error: e.message };
    throw e;
  }
}

export const getBoost = async (id: string): Promise<Boost | null> => (await db.select().from(socialBoosts).where(eq(socialBoosts.id, id)))[0] ?? null;
export const boostsOf = (targetIds: string[]): Promise<Boost[]> => (targetIds.length ? db.select().from(socialBoosts).where(inArray(socialBoosts.targetId, targetIds)).orderBy(desc(socialBoosts.createdAt)) : Promise.resolve([]));
export async function listBoosts() {
  return db
    .select({ boost: socialBoosts, text: socialPosts.text, postId: socialPosts.id, platform: socialAccounts.platform })
    .from(socialBoosts)
    .innerJoin(socialPostTargets, eq(socialPostTargets.id, socialBoosts.targetId))
    .innerJoin(socialPosts, eq(socialPosts.id, socialPostTargets.postId))
    .innerJoin(socialAccounts, eq(socialAccounts.id, socialPostTargets.accountId))
    .orderBy(desc(socialBoosts.createdAt))
    .limit(100);
}

/** What the owner agrees to: every figure that decides who is charged, how much, and who sees it. */
export const boostSnapshot = (b: Boost) => ({ targetId: b.targetId, adAccountId: b.adAccountId, currency: b.currency, budgetCents: b.budgetCents, days: b.days, goal: b.goal, linkUrl: b.linkUrl, countries: b.countries, ageMin: b.ageMin, ageMax: b.ageMax, payer: b.payer });
export const boostHash = (b: Boost) => fingerprint(boostSnapshot(b));

function bodyFor(b: Omit<Boost, "id"> & { id?: string }, remoteId: string, start: Date) {
  return {
    postId: remoteId,
    name: `Inboxmill boost ${start.toISOString().slice(0, 10)}`,
    goal: b.goal,
    // A lifetime budget with an end: Meta never spends more than this in all.
    budget: { amount: b.budgetCents / 100, type: "lifetime" },
    schedule: { startDate: start.toISOString(), endDate: new Date(start.getTime() + b.days * DAY).toISOString() },
    targeting: { countries: b.countries, ageMin: b.ageMin, ageMax: b.ageMax, advantage_audience: 0 },
    linkUrl: b.linkUrl,
    dsaBeneficiary: b.payer,
    dsaPayor: b.payer,
    status: "ACTIVE",
  };
}

async function check(b: Omit<Boost, "id">, remoteId: string): Promise<R> {
  try {
    const r = await zernioCall<{ nodes?: { status: string }[] }>(`/ad-accounts/${encodeURIComponent(b.adAccountId)}/boosts/validations`, { method: "POST", json: bodyFor(b, remoteId, new Date(Date.now() + 10 * 60_000)), timeoutMs: 60_000 });
    return Array.isArray(r?.nodes) ? { ok: true } : { ok: false, error: m("Meta's check gave an answer Inboxmill could not read.") };
  } catch (e) {
    if (e instanceof ServiceError) return { ok: false, error: e.message };
    throw e;
  }
}

async function published(targetId: string) {
  const [t] = await db.select({ remoteId: socialPostTargets.remoteId, status: socialPostTargets.status, platform: socialAccounts.platform }).from(socialPostTargets).innerJoin(socialAccounts, eq(socialAccounts.id, socialPostTargets.accountId)).where(eq(socialPostTargets.id, targetId));
  return t?.status === "published" && t.remoteId && BOOSTABLE.includes(t.platform) ? t.remoteId : null;
}
const NOT_BOOSTABLE = m("Only a published Facebook or Instagram post can be boosted.");

/** Prepares a boost and has Meta check it. Nothing is spent. With a key, it is put before the owner. */
export async function prepareBoost(raw: z.input<typeof boostInput>, keyId?: string): Promise<Made> {
  const parsed = boostInput.safeParse(raw);
  if (!parsed.success) {
    const t = await readerT();
    return { ok: false, error: t("Check the {field}.", { field: String(parsed.error.issues[0]?.path[0] ?? "values") }) };
  }
  const { budget, ...i } = parsed.data;
  if (i.ageMin > i.ageMax) return { ok: false, error: m("The youngest age is above the oldest.") };
  const remoteId = await published(i.targetId);
  if (!remoteId) return { ok: false, error: NOT_BOOSTABLE };
  const accounts = await adAccounts();
  if (!accounts.ok) return accounts;
  const pays = accounts.accounts.find((a) => a.id === i.adAccountId);
  if (!pays) return { ok: false, error: m("That ad account is not connected in Zernio.") };
  const values = { ...i, countries: [...new Set(i.countries)].sort(), adAccountName: pays.name, currency: pays.currency, budgetCents: Math.round(budget * 100), createdByKeyId: keyId ?? null };
  const ok = await check(values as Omit<Boost, "id">, remoteId);
  if (!ok.ok) return ok;
  if (!keyId) return { ok: true, id: (await db.insert(socialBoosts).values(values).returning({ id: socialBoosts.id }))[0].id };
  return db.transaction(async (tx): Promise<Made> => {
    const [key] = await tx.select({ revokedAt: agentKeys.revokedAt }).from(agentKeys).where(eq(agentKeys.id, keyId)).for("share");
    if (!key || key.revokedAt) return { ok: false, error: "This key was revoked." };
    const [b] = await tx.insert(socialBoosts).values({ ...values, status: "awaiting_approval" }).returning();
    await requestApproval({ kind: BOOST_APPROVAL, subjectId: b.id, summary: `Spend up to ${budget} ${pays.currency} on a boost`, seen: boostSnapshot(b), keyId }, tx);
    return { ok: true, id: b.id };
  });
}

/** Spends money. Only reached from `confirmBoost`. */
async function start(b: Boost, from: "checked" | "awaiting_approval"): Promise<R> {
  const remoteId = await published(b.targetId);
  if (!remoteId) return { ok: false, error: NOT_BOOSTABLE };
  // Checked again right before: prices, rules and the account may have changed since.
  const ok = await check(b, remoteId);
  if (!ok.ok) return ok;
  const now = new Date();
  // From here on it counts as started, so it can never be started twice.
  const [taken] = await db.update(socialBoosts).set({ status: "starting", startedAt: now, endsAt: new Date(now.getTime() + b.days * DAY), error: null }).where(and(eq(socialBoosts.id, b.id), eq(socialBoosts.status, from))).returning();
  if (!taken) return { ok: false, error: m("This boost is no longer waiting.") };
  try {
    const job = await zernioCall<{ id?: string }>(`/ad-accounts/${encodeURIComponent(b.adAccountId)}/boosts`, { method: "POST", json: bodyFor(b, remoteId, now), idempotencyKey: b.idempotencyKey, timeoutMs: 60_000 });
    if (typeof job?.id !== "string") throw new ServiceError("", 200);
    await db.update(socialBoosts).set({ jobId: job.id }).where(eq(socialBoosts.id, b.id));
  } catch (e) {
    if (!(e instanceof ServiceError)) throw e;
    const unsure = e.status === null || e.status >= 500 || e.status === 408 || (e.status >= 200 && e.status < 300) || errorCode(e) === "idempotency_conflict";
    await db.update(socialBoosts).set(unsure ? { status: "unconfirmed", error: UNSURE } : { status: "failed", error: e.message }).where(eq(socialBoosts.id, b.id));
  }
  return { ok: true };
}
const UNSURE = m("Zernio did not say whether this boost started. Look in Meta Ads Manager before you try again: it may be spending.");

/** The owner says yes to the figures on their screen. */
export async function confirmBoost(id: string, seenHash: string, actor: Actor): Promise<R> {
  const b = await getBoost(id);
  if (!b) return { ok: false, error: m("This boost is gone.") };
  let r: R;
  if (b.status === "awaiting_approval") {
    const a = await openApproval(BOOST_APPROVAL, id);
    if (!a) return { ok: false, error: m("This is no longer waiting.") };
    r = await approve(a.id, { seenHash, current: boostSnapshot(b), actor, apply: () => start(b, "awaiting_approval") });
  } else if (b.status !== "checked") r = { ok: false, error: m("This is no longer waiting.") };
  else if (seenHash !== boostHash(b)) r = { ok: false, error: m("This changed after you opened it. Look at it again.") };
  else r = await start(b, "checked");
  if (!r.ok) return r;
  await recordAudit(actor, "boost.confirmed", id, `Up to ${b.budgetCents / 100} ${b.currency} from ${b.adAccountName}`);
  const after = await getBoost(id);
  return after?.status === "failed" || after?.status === "unconfirmed" ? { ok: false, error: after.error ?? m("The boost did not start.") } : { ok: true };
}

/** The owner says no, to an agent's boost or to their own that was not started. */
export async function dropBoost(id: string, reason: string, actor: Actor): Promise<R> {
  const a = await openApproval(BOOST_APPROVAL, id);
  if (a && !(await decline(a.id, reason, actor))) return { ok: false, error: m("This is no longer waiting.") };
  const rows = await db.update(socialBoosts).set({ status: "declined", error: a ? reason.trim().slice(0, 500) || m("Declined.") : null }).where(and(eq(socialBoosts.id, id), inArray(socialBoosts.status, ["checked", "awaiting_approval"]))).returning({ id: socialBoosts.id });
  return rows.length ? { ok: true } : { ok: false, error: m("This is no longer waiting.") };
}

/** Stops spending. */
export async function stopBoost(id: string, actor: Actor): Promise<R> {
  const b = await getBoost(id);
  if (b?.status !== "running" || !b.adId) return { ok: false, error: m("This boost is not running.") };
  try {
    await zernioCall(`/ads/${encodeURIComponent(b.adId)}`, { method: "PATCH", json: { status: "paused" } });
  } catch (e) {
    if (e instanceof ServiceError) {
      const t = await readerT();
      return { ok: false, error: t("{error} The boost may still be spending.", { error: e.message }) };
    }
    throw e;
  }
  await db.update(socialBoosts).set({ status: "stopped" }).where(eq(socialBoosts.id, id));
  await recordAudit(actor, "boost.stopped", id, b.adAccountName);
  return { ok: true };
}

/** Follows boosts under way: did it start, what has it cost, is it over? */
export async function followBoosts(now: Date = new Date()): Promise<void> {
  for (const b of await db.select().from(socialBoosts).where(inArray(socialBoosts.status, ["starting", "running", "stopped"]))) {
    try {
      if (b.status === "starting" && b.jobId) {
        const job = await zernioCall<{ status: string; result: { ads?: { adId: string }[] } | null; errors?: { message: string }[] }>(`/jobs/${encodeURIComponent(b.jobId)}`);
        if (job.status === "failed") await db.update(socialBoosts).set({ status: "failed", error: job.errors?.[0]?.message?.slice(0, 500) ?? m("Meta refused the boost.") }).where(eq(socialBoosts.id, b.id));
        if (job.status === "succeeded") {
          const adId = job.result?.ads?.[0]?.adId;
          await db.update(socialBoosts).set(adId ? { status: "running", adId } : { status: "unconfirmed", error: UNSURE }).where(eq(socialBoosts.id, b.id));
        }
      } else if (b.adId && (b.status === "running" || now.getTime() < (b.endsAt?.getTime() ?? 0) + 2 * DAY)) {
        const r = await zernioCall<{ data: { status: string; summary: Record<string, number> }[] }>("/metrics/ads", { query: { adId: b.adId } });
        const s = r.data?.[0]?.summary;
        const over = b.status === "running" && b.endsAt && now > b.endsAt;
        await db
          .update(socialBoosts)
          .set({ ...(s && Number.isFinite(s.spend) ? { spentCents: Math.round(s.spend * 100), results: Object.fromEntries(["impressions", "reach", "clicks", "engagement"].flatMap((k) => (Number.isFinite(s[k]) ? [[k, s[k]]] : []))) } : {}), ...(over ? { status: "ended" } : {}) })
          .where(and(eq(socialBoosts.id, b.id), eq(socialBoosts.status, b.status)));
      }
    } catch (e) {
      // Asked again in a while.
      if (!(e instanceof ServiceError)) throw e;
    }
  }
}

export async function recoverBoosts(): Promise<void> {
  await db.execute(sql`update social_boosts set status = 'unconfirmed', error = ${UNSURE} where status = 'starting' and started_at < now() - case when job_id is null then interval '10 minutes' else interval '1 day' end`);
  await db.execute(sql`update approvals a set status = case when b.status = 'awaiting_approval' then 'pending' else 'approved' end from social_boosts b
    where a.kind = ${BOOST_APPROVAL} and a.status = 'applying' and b.id = a.subject_id and (b.status <> 'awaiting_approval' or a.created_at < now() - interval '5 minutes')`);
}

export async function boostsOfRevokedKey(keyId: string, tx: Tx): Promise<void> {
  await tx.update(socialBoosts).set({ status: "declined", error: m("The key that asked for this was revoked.") }).where(and(eq(socialBoosts.status, "awaiting_approval"), inArray(socialBoosts.id, tx.select({ id: approvals.subjectId }).from(approvals).where(and(eq(approvals.kind, BOOST_APPROVAL), eq(approvals.requestedByKeyId, keyId), eq(approvals.status, "pending"))))));
}
