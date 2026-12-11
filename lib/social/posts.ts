import { and, asc, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { db, type Tx } from "@/db";
import { agentKeys, approvals, socialAccounts, socialPosts, socialPostTargets } from "@/db/schema";
import { approve, decline, openApproval, requestApproval, withdraw, type Approval } from "@/lib/approvals";
import type { Actor } from "@/lib/audit";
import { getMediaList, type Media } from "@/lib/media/service";
import { m, makeT, type T } from "@/lib/i18n/translate";
import { enqueue, JOBS } from "@/lib/queue";
import { platformLabel, problems } from "./platforms";

/** The reader's language. Loaded only when needed: the worker, which never needs it, cannot load server-only code. */
const readerT = async () => (await import("@/lib/i18n/server")).getT();

export const APPROVAL = "social_post";
export type SocialPost = typeof socialPosts.$inferSelect;
export type SocialTarget = typeof socialPostTargets.$inferSelect & { account: typeof socialAccounts.$inferSelect };
export type FullPost = SocialPost & { targets: SocialTarget[]; media: Media[] };
export type R = { ok: true } | { ok: false; error: string };

export const DRAFT_ONLY = m("Only a draft can be changed.");
export const GONE = m("This post no longer exists.");

export const postInput = z.object({
  text: z.string().max(70_000).default(""),
  link: z.string().trim().max(2000).default(""),
  mediaIds: z.array(z.uuid()).max(35).default([]),
  options: z.object({ title: z.string().trim().max(100).optional(), firstComment: z.string().trim().max(2000).optional(), story: z.boolean().optional() }).default({}),
  targets: z.array(z.object({ accountId: z.uuid(), textOverride: z.string().max(70_000).nullish() })).max(50).default([]),
  scheduledAt: z.coerce.date().nullish(),
});
export type PostInput = z.input<typeof postInput>;

export async function getPost(id: string): Promise<FullPost | null> {
  const [post] = await db.select().from(socialPosts).where(eq(socialPosts.id, id));
  return post ? (await fill([post]))[0] : null;
}

async function fill(posts: SocialPost[]): Promise<FullPost[]> {
  if (!posts.length) return [];
  const rows = await db
    .select({ t: socialPostTargets, account: socialAccounts })
    .from(socialPostTargets)
    .innerJoin(socialAccounts, eq(socialAccounts.id, socialPostTargets.accountId))
    .where(inArray(socialPostTargets.postId, posts.map((p) => p.id)))
    .orderBy(asc(socialAccounts.platform), asc(socialAccounts.name));
  const files = new Map((await getMediaList([...new Set(posts.flatMap((p) => p.mediaIds))])).map((m) => [m.id, m]));
  return posts.map((p) => ({ ...p, targets: rows.filter((r) => r.t.postId === p.id).map((r) => ({ ...r.t, account: r.account })), media: p.mediaIds.flatMap((id) => files.get(id) ?? []) }));
}

export async function listPosts(opts: { statuses?: string[]; from?: Date; to?: Date; limit?: number; offset?: number } = {}): Promise<FullPost[]> {
  const ranged = opts.from && opts.to;
  const rows = await db
    .select()
    .from(socialPosts)
    .where(and(opts.statuses ? inArray(socialPosts.status, opts.statuses) : undefined, ranged ? and(gte(socialPosts.scheduledAt, opts.from!), lt(socialPosts.scheduledAt, opts.to!)) : undefined))
    .orderBy(ranged ? asc(socialPosts.scheduledAt) : desc(sql`coalesce(${socialPosts.scheduledAt}, ${socialPosts.createdAt})`))
    .limit(opts.limit ?? 100)
    .offset(opts.offset ?? 0);
  return fill(rows);
}

async function writeTargets(tx: Tx, postId: string, targets: { accountId: string; textOverride?: string | null }[]) {
  await tx.delete(socialPostTargets).where(eq(socialPostTargets.postId, postId));
  const ids = [...new Set(targets.map((t) => t.accountId))];
  const known = ids.length ? await tx.select({ id: socialAccounts.id }).from(socialAccounts).where(and(inArray(socialAccounts.id, ids), eq(socialAccounts.hidden, false), sql`${socialAccounts.status} <> 'gone'`)) : [];
  if (known.length !== ids.length) throw new Error(m("A channel of this post is no longer connected."));
  if (ids.length) await tx.insert(socialPostTargets).values(ids.map((accountId) => ({ postId, accountId, textOverride: targets.find((t) => t.accountId === accountId)!.textOverride?.trim() || null })));
}

export async function createPost(raw: PostInput, keyId?: string): Promise<FullPost> {
  const { targets, ...input } = postInput.parse(raw);
  const id = await db.transaction(async (tx) => {
    const [row] = await tx.insert(socialPosts).values({ ...input, scheduledAt: input.scheduledAt ?? null, createdByKeyId: keyId ?? null, updatedAt: new Date() }).returning();
    await writeTargets(tx, row.id, targets);
    return row.id;
  });
  return (await getPost(id))!;
}

/** Replaces a draft's content. Anything past a draft must first be taken back. */
export async function updatePost(id: string, raw: PostInput, stamp: Date = new Date()): Promise<FullPost> {
  const { targets, ...input } = postInput.parse(raw);
  await db.transaction(async (tx) => {
    const [row] = await tx
      .update(socialPosts)
      .set({ ...input, scheduledAt: input.scheduledAt ?? null, updatedAt: stamp })
      .where(and(eq(socialPosts.id, id), eq(socialPosts.status, "draft")))
      .returning({ id: socialPosts.id });
    if (!row) throw new Error(DRAFT_ONLY);
    await writeTargets(tx, id, targets);
  });
  return (await getPost(id))!;
}

export async function deletePost(id: string): Promise<R> {
  const rows = await db.delete(socialPosts).where(and(eq(socialPosts.id, id), eq(socialPosts.status, "draft"))).returning({ id: socialPosts.id });
  return rows.length ? { ok: true } : { ok: false, error: m("Only a draft can be deleted.") };
}

const english = makeT("en", {});

/** What stops the post. `t` gives it in the reader's language; agents get English. */
export function postProblems(p: FullPost, t: T = english): string[] {
  const out = problems({ text: p.text, link: p.link, options: p.options, media: p.media, targets: p.targets.map((x) => ({ platform: x.account.platform, textOverride: x.textOverride })) }, t);
  if (p.media.length !== p.mediaIds.length) out.push(t("A file of this post was deleted. Choose another."));
  for (const x of p.targets) {
    const values = { platform: platformLabel(x.account.platform), name: x.account.name };
    if (x.account.status === "gone" || x.account.hidden) out.push(t("{platform} ({name}) is no longer connected.", values));
    else if (x.account.status === "reconnect") out.push(t("{platform} ({name}) wants a new login. Connect it again.", values));
  }
  return out;
}

const kick = () => enqueue(JOBS.socialPublish, {}, { singletonKey: "round" }).catch(() => {});

/** Sends the post on its way: at its time, or at once when it has none. It must still be in state `from`, and unchanged since `version`. */
async function release(id: string, from: string, at: Date | null, version: Date): Promise<R> {
  const rows = await db.update(socialPosts).set({ status: "scheduled", scheduledAt: at ?? new Date(), declineReason: null }).where(and(eq(socialPosts.id, id), eq(socialPosts.status, from), eq(socialPosts.updatedAt, version))).returning({ at: socialPosts.scheduledAt });
  if (!rows.length) return { ok: false, error: m("This post changed in the meantime. Look at it again.") };
  if (rows[0].at!.getTime() <= Date.now()) await kick();
  return { ok: true };
}

/** The owner's own post: no approval needed. `version` is when the owner saved it: an agent may have changed the draft since. */
export async function schedulePost(id: string, at: Date | null, version?: Date): Promise<R> {
  const p = await getPost(id);
  if (!p) return { ok: false, error: GONE };
  const [first] = postProblems(p, await readerT());
  if (first) return { ok: false, error: first };
  if (at && at.getTime() < Date.now() - 60_000) return { ok: false, error: m("That time has passed. Choose a later one.") };
  return release(id, "draft", at, version ?? p.updatedAt);
}

/** Back to a draft, as long as nothing has gone out. */
export async function unschedulePost(id: string): Promise<R> {
  const rows = await db.update(socialPosts).set({ status: "draft" }).where(and(eq(socialPosts.id, id), eq(socialPosts.status, "scheduled"))).returning({ id: socialPosts.id });
  return rows.length ? { ok: true } : { ok: false, error: m("It is too late: this post is already on its way.") };
}

/** What the owner approves: everything that decides what people will see, where and when. */
export const snapshot = (p: FullPost) => ({
  text: p.text,
  link: p.link,
  mediaIds: p.mediaIds,
  options: p.options,
  scheduledAt: p.scheduledAt,
  targets: p.targets.map((t) => ({ accountId: t.accountId, textOverride: t.textOverride })).sort((a, b) => (a.accountId < b.accountId ? -1 : 1)),
});

/** An agent asks to post. Nothing goes out until the owner approves. */
export async function requestPost(id: string, keyId: string, note?: string): Promise<R> {
  const p = await getPost(id);
  if (!p) return { ok: false, error: GONE };
  const found = postProblems(p);
  if (found.length) return { ok: false, error: found.join(" ") };
  return db.transaction(async (tx): Promise<R> => {
    // A revoke waits here, or this waits for it: a request of a revoked key must not appear after the revoke swept them up.
    const [key] = await tx.select({ revokedAt: agentKeys.revokedAt }).from(agentKeys).where(eq(agentKeys.id, keyId)).for("share");
    if (!key || key.revokedAt) return { ok: false, error: "This key was revoked." };
    const rows = await tx
      .update(socialPosts)
      .set({ status: "awaiting_approval", declineReason: null })
      .where(and(eq(socialPosts.id, id), eq(socialPosts.status, "draft"), eq(socialPosts.updatedAt, p.updatedAt)))
      .returning({ id: socialPosts.id });
    if (!rows.length) return { ok: false, error: DRAFT_ONLY };
    const where = p.targets.map((t) => platformLabel(t.account.platform)).join(", ");
    const r = await requestApproval({ kind: APPROVAL, subjectId: id, summary: `Post to ${where}`, seen: snapshot(p), keyId, note }, tx);
    return r.ok ? { ok: true } : r;
  });
}

export async function approvePost(id: string, seenHash: string, actor: Actor): Promise<R> {
  const [p, a] = await Promise.all([getPost(id), openApproval(APPROVAL, id)]);
  if (!p || !a) return { ok: false, error: m("This request is no longer waiting.") };
  const [first] = postProblems(p, await readerT());
  if (first) return { ok: false, error: first };
  return approve(a.id, { seenHash, current: snapshot(p), actor, apply: () => release(id, "awaiting_approval", p.scheduledAt, p.updatedAt) });
}

const backToDraft = (id: string, reason: string | null) => db.update(socialPosts).set({ status: "draft", declineReason: reason }).where(and(eq(socialPosts.id, id), eq(socialPosts.status, "awaiting_approval")));

export async function declinePost(id: string, reason: string, actor: Actor): Promise<R> {
  const a = await openApproval(APPROVAL, id);
  const done: Approval | null = a && (await decline(a.id, reason, actor));
  if (!done) return { ok: false, error: m("This request is no longer waiting.") };
  await backToDraft(id, done.reason);
  return { ok: true };
}

export async function withdrawPost(id: string, keyId: string): Promise<R> {
  const a = await openApproval(APPROVAL, id);
  if (!a || !(await withdraw(a.id, keyId))) return { ok: false, error: m("You have no request waiting for this post.") };
  await backToDraft(id, null);
  return { ok: true };
}

/** A crash can leave a request half decided. What happened to the post says how it ended. */
export async function recoverApprovals(): Promise<void> {
  await db.execute(sql`update approvals a set status = case when p.status = 'awaiting_approval' then 'pending' else 'approved' end,
    decided_at = case when p.status = 'awaiting_approval' then null else now() end
    from social_posts p where a.kind = ${APPROVAL} and a.status = 'applying' and p.id = a.subject_id`);
  await db.execute(sql`update social_posts p set status = 'draft' where p.status = 'awaiting_approval'
    and not exists (select 1 from approvals a where a.kind = ${APPROVAL} and a.subject_id = p.id and a.status in ('pending', 'applying'))`);
}

/** The posts a revoked key asked for become drafts again. */
export async function draftsOfRevokedKey(keyId: string, tx: Tx): Promise<void> {
  await tx
    .update(socialPosts)
    .set({ status: "draft", declineReason: m("The key that asked for this was revoked.") })
    .where(and(eq(socialPosts.status, "awaiting_approval"), inArray(socialPosts.id, tx.select({ id: approvals.subjectId }).from(approvals).where(and(eq(approvals.kind, APPROVAL), eq(approvals.requestedByKeyId, keyId), eq(approvals.status, "pending"))))));
}

/** The owner tries a channel again. A new key, because the old one would only repeat the old answer. */
export async function retryTarget(targetId: string): Promise<R> {
  const ok = await db.transaction(async (tx) => {
    const [t] = await tx
      .update(socialPostTargets)
      .set({ status: "waiting", idempotencyKey: sql`gen_random_uuid()`, firstTriedAt: null, handedAt: null, nextAttemptAt: null, attempts: 0, unsure: false, request: null, remoteId: null, error: null })
      .where(and(eq(socialPostTargets.id, targetId), inArray(socialPostTargets.status, ["failed", "unconfirmed"])))
      .returning();
    if (t) await tx.update(socialPosts).set({ status: "publishing" }).where(eq(socialPosts.id, t.postId));
    return !!t;
  });
  if (!ok) return { ok: false, error: m("There is nothing to try again.") };
  await kick();
  return { ok: true };
}
