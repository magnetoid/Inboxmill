// Gives posts that are due to Zernio and follows them until they are out. Runs in the worker.
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { socialAccounts, socialPosts, socialPostTargets } from "@/db/schema";
import { ServiceError } from "@/lib/connectors/http";
import { m } from "@/lib/i18n/translate";
import { mediaUrl } from "@/lib/media/service";
import { baseUrl } from "@/lib/workspace/context";
import { fullText, PLATFORMS } from "./platforms";
import { getPost, type FullPost, type SocialTarget } from "./posts";
import { errorCode, zernioCall, type ZPost } from "./zernio";

const MIN = 60_000;
/** Zernio remembers a key for 24 hours. After that a repeat could post twice, so we stop before it. */
const KEY_LIFE = 23 * 60 * MIN;
const STUCK = 5 * MIN;
const MAX_TRIES = 8;
const UNSURE = m("Zernio did not say whether this went out. Look at the channel before you try again.");

/** The request for one channel. The same post always gives the same request: Zernio refuses a repeat that differs. */
export function requestFor(p: FullPost, t: SocialTarget, base: string) {
  const { platform } = t.account;
  const def = PLATFORMS[platform];
  const { title, firstComment, story } = p.options;
  const options: Record<string, unknown> = {};
  if (def?.story && story) options.contentType = "story";
  if (def?.firstComment && firstComment && !options.contentType) options.firstComment = firstComment;
  if (def?.title && title) options.title = title;
  if (platform === "pinterest" && p.link) options.link = p.link;
  if (platform === "youtube") options.visibility = "public";
  if (platform === "tiktok") {
    const video = p.media.some((m) => m.kind === "video");
    // TikTok wants to hear that a person saw the post and agreed. The owner did: they wrote it or approved it.
    Object.assign(options, { privacyLevel: "PUBLIC_TO_EVERYONE", allowComment: true, contentPreviewConfirmed: true, expressConsentGiven: true }, video ? { allowDuet: true, allowStitch: true } : {});
  }
  const content = fullText(platform, t.textOverride ?? p.text, p.link);
  return {
    ...(content ? { content } : {}),
    publishNow: true,
    ...(p.media.length ? { mediaItems: p.media.map((m) => ({ type: m.kind, url: mediaUrl(m, base), filename: m.filename, mimeType: m.mime, size: m.size, ...(m.alt ? { altText: m.alt } : {}) })) } : {}),
    platforms: [{ platform, accountId: t.account.externalId, ...(Object.keys(options).length ? { platformOptions: options } : {}) }],
  };
}

const set = (id: string, values: Partial<typeof socialPostTargets.$inferInsert>, whenStatus: string) =>
  db.update(socialPostTargets).set(values).where(and(eq(socialPostTargets.id, id), eq(socialPostTargets.status, whenStatus)));

/** A problem that may pass by itself, so trying again makes sense. */
const passing = (e: ServiceError) => e.status === null || e.status >= 500 || e.status === 429 || e.status === 408 || (e.status >= 200 && e.status < 300) || errorCode(e) === "idempotency_conflict";

async function hand(targetId: string, now: Date): Promise<void> {
  const [row] = await db.select({ postId: socialPostTargets.postId }).from(socialPostTargets).where(eq(socialPostTargets.id, targetId));
  const post = row && (await getPost(row.postId));
  const t = post?.targets.find((x) => x.id === targetId);
  if (!post || !t) return;
  // Once it may be out, no later refusal makes it certain that it is not.
  const stop = (error: string) => set(t.id, t.unsure ? { status: "unconfirmed", error: `${UNSURE} The last try said: ${error}` } : { status: "failed", error }, "handing");
  if (post.media.length !== post.mediaIds.length) return void (await stop(m("A file of this post was deleted.")));
  if (t.account.status === "gone") return void (await stop(m("This channel is no longer connected.")));
  const body: ReturnType<typeof requestFor> = t.request ? JSON.parse(t.request) : requestFor(post, t, await baseUrl());
  if (body.mediaItems && !body.mediaItems[0].url.startsWith("https://")) return void (await stop(m("Pictures and videos can only be posted when Inboxmill has a public https address.")));
  if (!t.request) await set(t.id, { request: JSON.stringify(body) }, "handing");
  try {
    const r = await zernioCall<{ id?: string; type?: string; result?: { postId?: string } | null; platforms?: unknown }>("/posts", { method: "POST", json: body, idempotencyKey: t.idempotencyKey, timeoutMs: 60_000 });
    // A post that goes out now is answered with its job, "job_post_<post id>".
    const id = typeof r?.id === "string" ? (r.id.match(/^job_post_(.+)$/)?.[1] ?? (Array.isArray(r.platforms) ? r.id : undefined)) : undefined;
    const remoteId = id ?? r?.result?.postId;
    if (!remoteId) throw new ServiceError("Zernio gave an answer Inboxmill could not read.", 200);
    await set(t.id, { status: "publishing", remoteId, error: null }, "handing");
  } catch (e) {
    if (!(e instanceof ServiceError)) throw e;
    if (!passing(e)) {
      const words = errorCode(e) === "duplicate_content" ? m("The same post went to this channel in the last 24 hours, so the network would refuse it.") : e.message;
      return void (await stop(words));
    }
    // attempts already counts this one.
    if (t.attempts >= MAX_TRIES) return void (await set(t.id, e.status === 429 && !t.unsure ? { status: "failed", error: e.message } : { status: "unconfirmed", error: UNSURE }, "handing"));
    const wait = Math.max((e.retryAfter ?? 0) * 1000, Math.min(2 ** t.attempts, 60) * MIN);
    await set(t.id, { status: "waiting", unsure: t.unsure || e.status !== 429, error: e.message, nextAttemptAt: new Date(now.getTime() + wait) }, "handing");
  }
}

/** Asks Zernio how a post it has is doing. */
async function follow(t: typeof socialPostTargets.$inferSelect, now: Date): Promise<void> {
  let post: ZPost;
  try {
    post = await zernioCall<ZPost>(`/posts/${encodeURIComponent(t.remoteId!)}`);
  } catch (e) {
    if (!(e instanceof ServiceError)) throw e;
    if (e.status === 404) await set(t.id, { status: "unconfirmed", error: UNSURE }, "publishing");
    // A wrong key or a busy service says nothing about the post. Ask again later.
    else if (t.firstTriedAt && now.getTime() - t.firstTriedAt.getTime() > KEY_LIFE) await set(t.id, { status: "unconfirmed", error: UNSURE }, "publishing");
    return;
  }
  const leg = post.platforms?.[0];
  if (leg?.status === "published") {
    const at = leg.publishedAt ? new Date(leg.publishedAt) : now;
    await set(t.id, { status: "published", url: leg.platformPostUrl && /^https?:\/\//.test(leg.platformPostUrl) ? leg.platformPostUrl : null, publishedAt: Number.isNaN(at.getTime()) ? now : at, error: null }, "publishing");
  } else if (leg?.status === "failed" || leg?.status === "cancelled" || post.status === "failed" || post.status === "cancelled") {
    const lapsed = leg?.error?.category === "auth_expired";
    if (lapsed) await db.update(socialAccounts).set({ status: "reconnect" }).where(eq(socialAccounts.id, t.accountId));
    await set(t.id, { status: "failed", error: lapsed ? m("The network wants a new login. Connect the channel again.") : (leg?.error?.message?.slice(0, 500) ?? m("The network refused this post.")) }, "publishing");
  } else if (t.firstTriedAt && now.getTime() - t.firstTriedAt.getTime() > KEY_LIFE) await set(t.id, { status: "unconfirmed", error: UNSURE }, "publishing");
}

/** One round: start what is due, follow what is under way, close what is done. */
export async function publishRound(now: Date = new Date()): Promise<void> {
  await db.execute(sql`update social_posts set status = 'publishing' where status = 'scheduled' and scheduled_at <= ${now}`);
  // The worker died while handing over. The key makes a repeat safe while Zernio still remembers it.
  const stuck = new Date(now.getTime() - STUCK);
  const old = new Date(now.getTime() - KEY_LIFE);
  await db.execute(sql`update social_post_targets set status = case when first_tried_at > ${old} then 'waiting' else 'unconfirmed' end, unsure = true,
    error = case when first_tried_at > ${old} then error else ${UNSURE} end where status = 'handing' and handed_at < ${stuck}`);
  // Tried, not known to have failed, and the key is about to be forgotten.
  await db.execute(sql`update social_post_targets set status = 'unconfirmed', error = ${UNSURE} where status = 'waiting' and first_tried_at <= ${old}`);

  for (;;) {
    const claimed = await db.execute<{ id: string }>(sql`update social_post_targets set status = 'handing', handed_at = ${now}, first_tried_at = coalesce(first_tried_at, ${now}), attempts = attempts + 1
      where id = (select t.id from social_post_targets t join social_posts p on p.id = t.post_id
        where p.status = 'publishing' and t.status = 'waiting' and (t.next_attempt_at is null or t.next_attempt_at <= ${now})
        order by p.scheduled_at limit 1 for update of t skip locked) returning id`);
    if (!claimed.rows.length) break;
    await hand(claimed.rows[0].id, now);
  }

  // The 50 asked about longest ago. Each is stamped a moment after this round when asked, so it goes
  // behind those handed over in this round, and the next round asks the ones this round left out.
  const asked = new Date(now.getTime() + 1);
  for (const t of await db.select().from(socialPostTargets).where(eq(socialPostTargets.status, "publishing")).orderBy(asc(socialPostTargets.handedAt), asc(socialPostTargets.id)).limit(50)) {
    await db.update(socialPostTargets).set({ handedAt: asked }).where(and(eq(socialPostTargets.id, t.id), eq(socialPostTargets.status, "publishing")));
    await follow(t, now);
  }
  await settle();
}

/** A post is over when every channel is. */
async function settle(): Promise<void> {
  const open = await db.select({ id: socialPosts.id }).from(socialPosts).where(eq(socialPosts.status, "publishing"));
  if (!open.length) return;
  const targets = await db.select({ postId: socialPostTargets.postId, status: socialPostTargets.status }).from(socialPostTargets).where(inArray(socialPostTargets.postId, open.map((p) => p.id)));
  for (const { id } of open) {
    const all = targets.filter((t) => t.postId === id).map((t) => t.status);
    if (all.some((s) => s === "waiting" || s === "handing" || s === "publishing")) continue;
    const out = all.filter((s) => s === "published").length;
    await db.update(socialPosts).set({ status: out === all.length && out > 0 ? "published" : out ? "partial" : "failed" }).where(and(eq(socialPosts.id, id), eq(socialPosts.status, "publishing")));
  }
}

/** Is there anything for a round to do? Asked every minute. */
export async function workWaiting(now: Date = new Date()): Promise<boolean> {
  const r = await db.execute(sql`select 1 from social_posts where status = 'publishing' or (status = 'scheduled' and scheduled_at <= ${now}) limit 1`);
  return r.rows.length > 0;
}
