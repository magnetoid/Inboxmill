// What people say on the networks, and answers to it. Zernio is asked every ten minutes, which is how often its own copy changes.
import { and, count, desc, eq, inArray, sql } from "drizzle-orm";
import { db, type Tx } from "@/db";
import { agentKeys, approvals, socialAccounts, socialInbox, socialReplies } from "@/db/schema";
import { approve, decline, openApproval, requestApproval } from "@/lib/approvals";
import type { Actor } from "@/lib/audit";
import { ServiceError } from "@/lib/connectors/http";
import { noteState } from "@/lib/connectors/store";
import { m, makeT, type T } from "@/lib/i18n/translate";
import { currentProfile } from "./accounts";
import { platformLabel } from "./platforms";
import { errorCode, zernioAll, zernioCall, zernioConnection } from "./zernio";

export const REPLY_APPROVAL = "social_reply";
export type InboxItem = typeof socialInbox.$inferSelect & { account: typeof socialAccounts.$inferSelect; replies: (typeof socialReplies.$inferSelect)[] };
type R = { ok: true } | { ok: false; error: string };

const DAY = 86_400_000;
const short = (s: string | null | undefined, n: number) => (s ?? "").trim().slice(0, n);
const web = (u: string | null | undefined) => (u && /^https?:\/\//.test(u) ? u : null);
const time = (s: string | null | undefined) => {
  const d = new Date(s ?? "");
  return Number.isNaN(d.getTime()) ? new Date() : d;
};

type Row = Omit<typeof socialInbox.$inferInsert, "accountId">;
type CommentRow = { id: string; message: string; createdTime: string; from: { name?: string | null; username?: string | null; isOwner?: boolean }; url?: string | null; replies?: CommentRow[] | null };

/** Shown for a review without words. */
export const REVIEW_WORDS = { positive: m("Recommends you."), negative: m("Does not recommend you.") };
/** Starts the reason a kind could not be read, when the plan leaves it out. Zernio's own words follow. */
export const PLAN_OFF = m("Your Zernio plan does not include this.");

const OUTDATED = m("They wrote again, so this answer no longer fits.");
/** An answer that waits for approval was written for what they said before. */
async function dropSuggestions(itemId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const rows = await tx.update(socialReplies).set({ status: "declined", error: OUTDATED }).where(and(eq(socialReplies.itemId, itemId), eq(socialReplies.status, "awaiting_approval"))).returning({ id: socialReplies.id });
    if (rows.length) await tx.update(approvals).set({ status: "declined", reason: OUTDATED, decidedAt: new Date() }).where(and(eq(approvals.kind, REPLY_APPROVAL), inArray(approvals.subjectId, rows.map((r) => r.id)), inArray(approvals.status, ["pending", "applying"])));
  });
}

/** Reads what is new. Each kind is read on its own: one a plan leaves out does not stop the others. */
export async function pollInbox(now: Date = new Date()): Promise<void> {
  const c = await zernioConnection();
  if (!c) return;
  const accounts = new Map((await db.select().from(socialAccounts).where(and(eq(socialAccounts.hidden, false), eq(socialAccounts.status, "connected")))).map((a) => [a.externalId, a]));
  if (!accounts.size) return;
  const off: Record<string, string> = {};
  const read = async (what: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (e) {
      if (!(e instanceof ServiceError)) throw e;
      // 402 and 403: the plan leaves it out. Anything else may pass.
      off[what] = e.status === 402 || e.status === 403 ? `${PLAN_OFF} ${e.message}` : e.message;
    }
  };
  /** New rows come in as open. One seen before opens again only when `newer` and something was said since. */
  const keep = async (externalAccount: string, row: Row, newer = false) => {
    const account = accounts.get(externalAccount);
    if (!account) return;
    const changed = { text: row.text, author: row.author, receivedAt: row.receivedAt };
    const q = db.insert(socialInbox).values({ ...row, accountId: account.id });
    if (!newer) return void (await q.onConflictDoNothing());
    const [said] = await q.onConflictDoUpdate({ target: [socialInbox.kind, socialInbox.externalId], set: { ...changed, status: "open" }, setWhere: sql`${socialInbox.receivedAt} < ${row.receivedAt}` }).returning({ id: socialInbox.id });
    if (said) await dropSuggestions(said.id);
  };
  const profileId = await currentProfile().catch((e) => {
    if (e instanceof ServiceError) return null;
    throw e;
  });
  if (!profileId) return;

  await read("comments", async () => {
    const since = new Date(now.getTime() - 30 * DAY).toISOString();
    const seen = (c.state.commentCounts ?? {}) as Record<string, number>;
    const next: Record<string, number> = {};
    const posts = await zernioAll<{ id: string; accountId: string; content: string; permalink: string | null; commentCount: number; isAd?: boolean }>("/comments/posts", { profileId, since, minComments: "1" }, 2);
    for (const p of posts.filter((x) => !x.isAd && accounts.has(x.accountId))) {
      const key = `${p.accountId}:${p.id}`;
      next[key] = p.commentCount;
      // Nothing new under this post since the last look.
      if (seen[key] === p.commentCount) continue;
      try {
        const take = async (list: CommentRow[]) => {
          for (const m of list) {
            if (!m.from?.isOwner) await keep(p.accountId, { kind: "comment", externalId: m.id, author: short(m.from?.name || m.from?.username, 200), text: short(m.message, 5000), about: short(p.content, 200), url: web(m.url) ?? web(p.permalink), receivedAt: time(m.createdTime) });
            if (Array.isArray(m.replies)) await take(m.replies.filter((x) => x && typeof x.id === "string"));
          }
        };
        await take(await zernioAll<CommentRow>("/comments", { accountId: p.accountId, postId: p.id }, 3));
      } catch (e) {
        if (!(e instanceof ServiceError)) throw e;
        delete next[key]; // Looked at again next time.
        if (e.status === 429) throw e;
      }
    }
    await noteState(c.id, { commentCounts: next });
  });
  await read("messages", async () => {
    type Conv = { id: string | null; accountId: string; participantName: string | null; lastMessage: string | null; updatedTime: string; url?: string | null; unreadCount?: number };
    for (const m of await zernioAll<Conv>("/conversations", { profileId, status: "active", unread: "true", include: "unreadCount" }, 2)) {
      if (m.id && m.unreadCount !== 0) await keep(m.accountId, { kind: "message", externalId: m.id, author: short(m.participantName, 200), text: short(m.lastMessage, 5000), url: web(m.url), receivedAt: time(m.updatedTime) }, true);
    }
  });
  await read("reviews", async () => {
    type Rev = { id: string; accountId: string; rating: number | null; recommendation: string | null; text: string | null; createdAt: string; reviewer: { name: string | null }; hasReply: boolean };
    for (const r of await zernioAll<Rev>("/reviews", { profileId, hasReply: "false" }, 2)) {
      const words = r.text || (r.recommendation === "positive" ? REVIEW_WORDS.positive : r.recommendation === "negative" ? REVIEW_WORDS.negative : "");
      await keep(r.accountId, { kind: "review", externalId: r.id, author: short(r.reviewer?.name, 200), text: short(words, 5000), rating: r.rating, receivedAt: time(r.createdAt) });
    }
  });
  await read("mentions", async () => {
    type Men = { id: string; accountId: string; content: string | null; permalink: string | null; authorName: string | null; authorUsername: string | null; publishedAt: string };
    for (const m of await zernioAll<Men>("/mentions", { profileId }, 2)) await keep(m.accountId, { kind: "mention", externalId: m.id, author: short(m.authorName || m.authorUsername, 200), text: short(m.content, 5000), url: web(m.permalink), receivedAt: time(m.publishedAt) });
  });
  await noteState(c.id, { inboxOff: off, inboxReadAt: now.toISOString() });
}

export async function listInbox(opts: { status?: string; kind?: string; limit?: number; offset?: number } = {}): Promise<InboxItem[]> {
  const rows = await db
    .select({ i: socialInbox, account: socialAccounts })
    .from(socialInbox)
    .innerJoin(socialAccounts, eq(socialAccounts.id, socialInbox.accountId))
    .where(and(opts.status ? eq(socialInbox.status, opts.status) : undefined, opts.kind ? eq(socialInbox.kind, opts.kind) : undefined))
    .orderBy(desc(socialInbox.receivedAt))
    .limit(opts.limit ?? 50)
    .offset(opts.offset ?? 0);
  return withReplies(rows.map((r) => ({ ...r.i, account: r.account })));
}

async function withReplies(rows: Omit<InboxItem, "replies">[]): Promise<InboxItem[]> {
  const replies = rows.length ? await db.select().from(socialReplies).where(inArray(socialReplies.itemId, rows.map((r) => r.id))).orderBy(socialReplies.createdAt) : [];
  return rows.map((r) => ({ ...r, replies: replies.filter((x) => x.itemId === r.id) }));
}

export async function getItem(id: string): Promise<InboxItem | null> {
  const rows = await db.select({ i: socialInbox, account: socialAccounts }).from(socialInbox).innerJoin(socialAccounts, eq(socialAccounts.id, socialInbox.accountId)).where(eq(socialInbox.id, id));
  return (await withReplies(rows.map((r) => ({ ...r.i, account: r.account }))))[0] ?? null;
}

export async function openItems(): Promise<number> {
  const [{ n }] = await db.select({ n: count() }).from(socialInbox).where(eq(socialInbox.status, "open"));
  return n;
}

/** Answers agents suggested that wait for the owner. */
export const suggestedReplies = (): Promise<number> => db.$count(socialReplies, eq(socialReplies.status, "awaiting_approval"));

export async function setDone(id: string, done: boolean): Promise<void> {
  await db.update(socialInbox).set({ status: done ? "done" : "open" }).where(eq(socialInbox.id, id));
}

const english = makeT("en", {});
/** Why an item cannot be answered from here, or null when it can. `t` gives it in the reader's language; agents get English. */
export const noReply = (i: InboxItem, t: T = english): string | null => (i.kind === "mention" && i.account.platform !== "instagram" ? t("{platform} does not let apps answer a mention.", { platform: platformLabel(i.account.platform) }) : null);

const UNSURE = m("Zernio did not say whether this answer went out. Look at the channel before you try again.");

async function deliver(replyId: string): Promise<R> {
  const [reply] = await db.select().from(socialReplies).where(eq(socialReplies.id, replyId));
  const item = reply && (await getItem(reply.itemId));
  if (!reply || !item) return { ok: false, error: m("This is gone.") };
  const at = encodeURIComponent(item.externalId);
  const send = (path: string, json: object) => zernioCall(path, { method: "POST", json, idempotencyKey: reply.idempotencyKey, timeoutMs: 60_000 });
  try {
    if (item.kind === "comment") await send(`/comments/${at}/replies`, { text: reply.text });
    else if (item.kind === "message") await send("/messages", { conversationId: item.externalId, message: reply.text });
    else if (item.kind === "review") await send(`/reviews/${at}/replies`, { text: reply.text });
    else await send(`/mentions/${at}/replies`, { text: reply.text });
  } catch (e) {
    if (!(e instanceof ServiceError)) throw e;
    const unsure = e.status === null || e.status >= 500 || (e.status >= 200 && e.status < 300) || errorCode(e) === "idempotency_conflict";
    const error = unsure ? UNSURE : e.message;
    await db.update(socialReplies).set({ status: unsure ? "unconfirmed" : "failed", error }).where(eq(socialReplies.id, replyId));
    return { ok: false, error };
  }
  await db.update(socialReplies).set({ status: "sent", sentAt: new Date(), error: null }).where(eq(socialReplies.id, replyId));
  // A newer message that arrived while the answer went out stays open: the answer was to the older one.
  await db.update(socialInbox).set({ status: "done" }).where(and(eq(socialInbox.id, item.id), eq(socialInbox.receivedAt, item.receivedAt)));
  return { ok: true };
}

const checked = (item: InboxItem | null, text: string): R => {
  if (!item) return { ok: false, error: m("This is gone.") };
  if (!text.trim()) return { ok: false, error: m("Write an answer.") };
  if (text.length > 4000) return { ok: false, error: m("The answer is too long.") };
  const no = noReply(item);
  return no ? { ok: false, error: no } : { ok: true };
};

/** The owner answers. It goes out at once. */
export async function reply(itemId: string, text: string): Promise<R> {
  const r = checked(await getItem(itemId), text);
  if (!r.ok) return r;
  const [row] = await db.insert(socialReplies).values({ itemId, text: text.trim(), status: "sending" }).returning();
  return deliver(row.id);
}

export const replySnapshot = (item: InboxItem, r: { text: string }) => ({ kind: item.kind, to: item.externalId, said: item.text, answer: r.text });

/** An agent suggests an answer. It waits for the owner. */
export async function requestReply(itemId: string, text: string, keyId: string): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const item = await getItem(itemId);
  const ok = checked(item, text);
  if (!ok.ok) return ok;
  return db.transaction(async (tx) => {
    const [key] = await tx.select({ revokedAt: agentKeys.revokedAt }).from(agentKeys).where(eq(agentKeys.id, keyId)).for("share");
    if (!key || key.revokedAt) return { ok: false as const, error: "This key was revoked." };
    // One suggestion at a time for each item.
    await tx.select({ id: socialInbox.id }).from(socialInbox).where(eq(socialInbox.id, itemId)).for("update");
    const [waits] = await tx.select({ id: socialReplies.id }).from(socialReplies).where(and(eq(socialReplies.itemId, itemId), eq(socialReplies.status, "awaiting_approval")));
    if (waits) return { ok: false as const, error: "An answer to this already waits for the owner." };
    const [row] = await tx.insert(socialReplies).values({ itemId, text: text.trim(), status: "awaiting_approval", createdByKeyId: keyId }).returning();
    await requestApproval({ kind: REPLY_APPROVAL, subjectId: row.id, summary: `Answer a ${item!.kind} on ${platformLabel(item!.account.platform)}`, seen: replySnapshot(item!, row), keyId }, tx);
    return { ok: true as const, id: row.id };
  });
}

export async function approveReply(replyId: string, seenHash: string, actor: Actor): Promise<R> {
  const [row] = await db.select().from(socialReplies).where(eq(socialReplies.id, replyId));
  const [item, a] = await Promise.all([row ? getItem(row.itemId) : null, openApproval(REPLY_APPROVAL, replyId)]);
  if (!row || !item || !a) return { ok: false, error: m("This is no longer waiting.") };
  let result: R = { ok: true };
  const r = await approve(a.id, {
    seenHash,
    current: replySnapshot(item, row),
    actor,
    // Approved is approved. How the sending went is on the answer itself.
    apply: async () => {
      const taken = await db.update(socialReplies).set({ status: "sending" }).where(and(eq(socialReplies.id, replyId), eq(socialReplies.status, "awaiting_approval"))).returning({ id: socialReplies.id });
      if (!taken.length) return { ok: false, error: m("This is no longer waiting.") };
      result = await deliver(replyId);
      return { ok: true };
    },
  });
  return r.ok ? result : r;
}

export async function declineReply(replyId: string, reason: string, actor: Actor): Promise<R> {
  const a = await openApproval(REPLY_APPROVAL, replyId);
  const done = a && (await decline(a.id, reason, actor));
  if (!done) return { ok: false, error: m("This is no longer waiting.") };
  await db.update(socialReplies).set({ status: "declined", error: done.reason }).where(and(eq(socialReplies.id, replyId), eq(socialReplies.status, "awaiting_approval")));
  return { ok: true };
}

/** Tidies up after a crash: an answer that was being sent may or may not be out. */
export async function recoverReplies(): Promise<void> {
  await db.execute(sql`update social_replies set status = 'unconfirmed', error = ${UNSURE} where status = 'sending' and created_at < now() - interval '1 day'`);
  await db.execute(sql`update approvals a set status = case when r.status = 'awaiting_approval' then 'pending' else 'approved' end from social_replies r where a.kind = ${REPLY_APPROVAL} and a.status = 'applying' and r.id = a.subject_id and r.status <> 'sending'`);
}

export async function repliesOfRevokedKey(keyId: string, tx: Tx): Promise<void> {
  await tx.update(socialReplies).set({ status: "declined", error: m("The key that asked for this was revoked.") }).where(and(eq(socialReplies.status, "awaiting_approval"), eq(socialReplies.createdByKeyId, keyId), inArray(socialReplies.id, tx.select({ id: approvals.subjectId }).from(approvals).where(and(eq(approvals.kind, REPLY_APPROVAL), eq(approvals.status, "pending"))))));
}

/** A conversation's latest messages, read live. Oldest first. */
export async function readThread(item: InboxItem): Promise<{ id: string; mine: boolean; text: string; at: Date | null }[]> {
  if (item.kind !== "message") return [];
  try {
    const r = await zernioCall<{ data: { id: string; direction: string; message: string | null; createdAt?: string; sentAt?: string }[]; sortApplied?: string }>(`/conversations/${encodeURIComponent(item.externalId)}/messages`, { query: { limit: 30, sort: "sent-desc" } });
    const list = (r.data ?? []).map((m) => ({ id: m.id, mine: m.direction === "outgoing", text: short(m.message, 5000), at: m.sentAt || m.createdAt ? time(m.sentAt ?? m.createdAt) : null }));
    return r.sortApplied === "sent-asc" ? list : list.reverse();
  } catch (e) {
    if (e instanceof ServiceError) return [];
    throw e;
  }
}
