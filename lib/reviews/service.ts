// What customers think of the products: written from a link in their email, decided on by the owner, shown on the shop's site.
import { and, avg, count, desc, eq, gte, inArray, isNotNull, lte, sql } from "drizzle-orm";
import { db, type Tx } from "@/db";
import { agentKeys, approvals, contacts, orders, products, reviews } from "@/db/schema";
import { approve, decline, openApproval, requestApproval } from "@/lib/approvals";
import { recordAudit, type Actor } from "@/lib/audit";
import { emit } from "@/lib/events/emit";
import { m } from "@/lib/i18n/translate";
import { deleteMedia, getMediaList, mediaUrl } from "@/lib/media/service";
import { COUNTED } from "@/lib/shop/link";
import { baseUrl } from "@/lib/workspace/context";
import { savePhoto } from "./photos";
import { getReviewSettings } from "./settings";
import { AUTHOR_MAX, PHOTOS, REPLY_MAX, TEXT_MAX, TITLE_MAX, type ReviewStatus } from "./types";

export const REVIEW_REPLY = "review_reply";
export type Review = typeof reviews.$inferSelect;
type R = { ok: true } | { ok: false; error: string };
const GONE = m("This review is gone.");
const OUTDATED = m("The review was changed, so this answer may no longer fit.");

/** Plain words: no control characters, and nothing that would become a personal field in an email. */
const words = (s: unknown, most: number, lines = false): string =>
  String(s ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(lines ? /[\u0000-\u0009\u000b-\u001f\u007f‪-‮⁦-⁩]/g : /[\u0000-\u001f\u007f‪-‮⁦-⁩]/g, " ")
    .replace(/\{(?=\{)/g, "{ ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, most);

export type Item = { /** The shop's id. */ product: string; name: string; image: string | null; url: string | null; mine: Pick<Review, "rating" | "title" | "text" | "author" | "photos" | "status"> | null };
export type Reviewable = { orderId: string; contactId: string; number: string; /** The name to offer: "Ana P." */ name: string; items: Item[] };

/** What this person can review from this order: products they paid for that the shop still knows. Null when the link leads nowhere. */
export async function reviewable(orderId: string, contactId: string): Promise<Reviewable | null> {
  const [row] = await db.select({ o: orders, c: contacts }).from(orders).innerJoin(contacts, eq(contacts.id, orders.contactId)).where(and(eq(orders.id, orderId), eq(contacts.id, contactId)));
  if (!row || !(COUNTED as readonly string[]).includes(row.o.status)) return null;
  const ids = [...new Set(row.o.items.map((i) => String(i.productId)).filter(Boolean))];
  if (!ids.length) return null;
  const [known, mine] = await Promise.all([db.select().from(products).where(inArray(products.externalId, ids)), db.select().from(reviews).where(and(eq(reviews.contactId, contactId), inArray(reviews.product, ids)))]);
  const items = ids.flatMap((id): Item[] => {
    const p = known.find((x) => x.externalId === id);
    const r = mine.find((x) => x.product === id);
    return p ? [{ product: id, name: p.name, image: p.image, url: p.url, mine: r ? { rating: r.rating, title: r.title, text: r.text, author: r.author, photos: r.photos, status: r.status } : null }] : [];
  });
  const last = row.c.lastName?.trim();
  return { orderId, contactId, number: row.o.number, name: [row.c.firstName?.trim(), last && `${[...last][0].toUpperCase()}.`].filter(Boolean).join(" ").slice(0, AUTHOR_MAX), items };
}

class TooMany extends Error {}
export type Written = { product: string; rating: number; title?: string; text?: string; author?: string; /** Pictures to add. */ photos?: Buffer[]; /** Ids of earlier pictures to keep. */ keep?: string[] };

/** One person writes about one product of their order, or changes what they wrote. */
export async function writeReview(link: { orderId: string; contactId: string }, w: Written): Promise<{ ok: true; status: ReviewStatus } | { ok: false; error: string }> {
  const order = await reviewable(link.orderId, link.contactId);
  const item = order?.items.find((i) => i.product === w.product);
  if (!order || !item) return { ok: false, error: m("This product cannot be reviewed.") };
  if (!Number.isInteger(w.rating) || w.rating < 1 || w.rating > 5) return { ok: false, error: m("Choose how many stars you give.") };
  const keeping = (had: string[]) => had.filter((id) => w.keep?.includes(id));
  if (keeping(item.mine?.photos ?? []).length + (w.photos?.length ?? 0) > PHOTOS) return { ok: false, error: m("That is too many pictures.") };
  const added: string[] = [];
  const undo = () => Promise.all(added.map((id) => deleteMedia(id)));
  for (const p of w.photos ?? []) {
    const id = await savePhoto(p);
    if (!id) {
      await undo();
      return { ok: false, error: m("One of the pictures could not be read. Use a JPG, PNG or WebP of at most 8 MB.") };
    }
    added.push(id);
  }
  const now = (await getReviewSettings()).publish === "now";
  const said = {
    productName: item.name,
    orderId: order.orderId,
    rating: w.rating,
    title: words(w.title, TITLE_MAX),
    text: words(w.text, TEXT_MAX, true),
    author: words(w.author, AUTHOR_MAX),
    status: now ? "published" : "pending",
    publishedAt: now ? new Date() : null,
    writtenAt: new Date(),
    suggestedReply: null,
    suggestedByKeyId: null,
  };
  let saved: Review;
  let dropped: string[] = [];
  try {
    ({ saved, dropped } = await db.transaction(async (tx) => {
      const mine = and(eq(reviews.contactId, order.contactId), eq(reviews.product, item.product));
      const [before] = await tx.select().from(reviews).where(mine).for("update");
      // What is kept is read here, under the lock: another window may have taken a picture away meanwhile.
      const photos = [...keeping(before?.photos ?? []), ...added];
      if (photos.length > PHOTOS) throw new TooMany();
      const [row] = await tx
        .insert(reviews)
        .values({ product: item.product, contactId: order.contactId, ...said, photos })
        .onConflictDoUpdate({ target: [reviews.contactId, reviews.product], set: { ...said, photos } })
        .returning();
      if (before?.suggestedReply) await tx.update(approvals).set({ status: "declined", reason: OUTDATED, decidedAt: new Date() }).where(and(eq(approvals.kind, REVIEW_REPLY), eq(approvals.subjectId, row.id), inArray(approvals.status, ["pending", "applying"])));
      return { saved: row, dropped: (before?.photos ?? []).filter((id) => !photos.includes(id)) };
    }));
  } catch (e) {
    await undo();
    if (e instanceof TooMany) return { ok: false, error: m("That is too many pictures.") };
    throw e;
  }
  for (const id of dropped) await deleteMedia(id);
  await emit("review.written", { review: { id: saved.id, product_id: saved.product, product: saved.productName, rating: saved.rating, title: saved.title, text: saved.text, author: saved.author, status: saved.status, written_at: saved.writtenAt.toISOString() }, contact: { id: order.contactId } });
  return { ok: true, status: saved.status as ReviewStatus };
}

export type ListFilter = { status?: ReviewStatus; product?: string; minStars?: number; maxStars?: number; /** Only those with an answer that waits for the owner. */ suggested?: boolean };
const matching = (f: ListFilter) =>
  and(f.status ? eq(reviews.status, f.status) : undefined, f.product ? eq(reviews.product, f.product) : undefined, f.minStars ? gte(reviews.rating, f.minStars) : undefined, f.maxStars ? lte(reviews.rating, f.maxStars) : undefined, f.suggested ? isNotNull(reviews.suggestedReply) : undefined);

/** Newest first. */
export async function listReviews(f: ListFilter & { limit?: number; offset?: number } = {}): Promise<Review[]> {
  return db.select().from(reviews).where(matching(f)).orderBy(desc(reviews.writtenAt), desc(reviews.id)).limit(f.limit ?? 50).offset(f.offset ?? 0);
}
export async function getReview(id: string): Promise<Review | null> {
  return (await db.select().from(reviews).where(eq(reviews.id, id)))[0] ?? null;
}
/** How many there are and how many stars on average, for what people can see unless `f` says otherwise. */
export async function reviewStats(f: ListFilter = { status: "published" }): Promise<{ count: number; average: number | null }> {
  const [r] = await db.select({ n: count(), avg: avg(reviews.rating) }).from(reviews).where(matching(f));
  return { count: r.n, average: r.avg === null ? null : Math.round(Number(r.avg) * 10) / 10 };
}
export async function reviewCounts(): Promise<Record<ReviewStatus, number>> {
  const rows = await db.select({ status: reviews.status, n: count() }).from(reviews).groupBy(reviews.status);
  const of = (s: ReviewStatus) => rows.find((r) => r.status === s)?.n ?? 0;
  return { pending: of("pending"), published: of("published"), rejected: of("rejected") };
}
export const suggestedReviewReplies = (): Promise<number> => db.$count(reviews, isNotNull(reviews.suggestedReply));

/** Addresses of the pictures of some reviews, by review. */
export async function photosOf(list: Pick<Review, "id" | "photos">[]): Promise<Map<string, string[]>> {
  const ids = list.flatMap((r) => r.photos);
  const [found, base] = await Promise.all([getMediaList(ids), baseUrl()]);
  return new Map(list.map((r) => [r.id, r.photos.flatMap((id) => found.filter((x) => x.id === id).map((x) => mediaUrl(x, base)))]));
}

/** The owner decides: shown, or not. `seen` is when the review they looked at was written, so a newer text is not published unread. */
export async function decide(id: string, status: "published" | "rejected", actor: Actor, seen?: Date): Promise<R> {
  const [row] = await db
    .update(reviews)
    .set({ status, publishedAt: status === "published" ? sql`coalesce(${reviews.publishedAt}, now())` : null })
    .where(and(eq(reviews.id, id), seen ? sql`date_trunc('milliseconds', ${reviews.writtenAt}) = ${seen.toISOString()}::timestamptz` : undefined))
    .returning();
  if (!row) return { ok: false, error: (await getReview(id)) ? m("They changed this review after you opened it. Look at it again.") : GONE };
  await recordAudit(actor, `review.${status}`, id, `Review of ${row.productName}, ${row.rating} of 5`);
  return { ok: true };
}

const checkAnswer = (text: string): string | null => (!text.trim() ? m("Write an answer.") : text.length > REPLY_MAX ? m("The answer is too long.") : null);

/** The shop's answer, shown under the review. Empty takes it away. */
export async function answer(id: string, text: string, actor: Actor): Promise<R> {
  const said = words(text, REPLY_MAX + 1, true);
  if (said && checkAnswer(said)) return { ok: false, error: checkAnswer(said)! };
  const [row] = await db.update(reviews).set({ reply: said || null, repliedAt: said ? new Date() : null }).where(eq(reviews.id, id)).returning();
  if (!row) return { ok: false, error: GONE };
  await recordAudit(actor, "review.answered", id, `Review of ${row.productName}`);
  return { ok: true };
}

export async function deleteReview(id: string, actor: Actor): Promise<void> {
  const [row] = await db.transaction(async (tx) => {
    await tx.update(approvals).set({ status: "declined", reason: GONE, decidedAt: new Date() }).where(and(eq(approvals.kind, REVIEW_REPLY), eq(approvals.subjectId, id), inArray(approvals.status, ["pending", "applying"])));
    return tx.delete(reviews).where(eq(reviews.id, id)).returning();
  });
  if (!row) return;
  for (const p of row.photos) await deleteMedia(p);
  await recordAudit(actor, "review.deleted", id, `Review of ${row.productName}, ${row.rating} of 5`);
}

// ---- answers agents suggest ----

/** Everything the owner sees when they say yes to an answer. */
export const replySnapshot = (r: Pick<Review, "rating" | "title" | "text" | "reply" | "suggestedReply">) => ({ rating: r.rating, title: r.title, said: r.text, now: r.reply, answer: r.suggestedReply });

export async function requestReviewReply(id: string, text: string, keyId: string): Promise<R> {
  const said = words(text, REPLY_MAX + 1, true);
  const bad = checkAnswer(said);
  if (bad) return { ok: false, error: bad };
  return db.transaction(async (tx) => {
    const [key] = await tx.select({ revokedAt: agentKeys.revokedAt }).from(agentKeys).where(eq(agentKeys.id, keyId)).for("share");
    if (!key || key.revokedAt) return { ok: false as const, error: "This key was revoked." };
    const [r] = await tx.select().from(reviews).where(eq(reviews.id, id)).for("update");
    if (!r) return { ok: false as const, error: GONE };
    if (r.suggestedReply) return { ok: false as const, error: "An answer to this already waits for the owner." };
    const asked = await requestApproval({ kind: REVIEW_REPLY, subjectId: id, summary: `Answer a review of ${r.productName}, ${r.rating} of 5`, seen: replySnapshot({ ...r, suggestedReply: said }), keyId }, tx);
    if (!asked.ok) return asked;
    await tx.update(reviews).set({ suggestedReply: said, suggestedByKeyId: keyId }).where(eq(reviews.id, id));
    return { ok: true as const };
  });
}

const NOT_WAITING = m("This is no longer waiting.");
export async function approveReviewReply(id: string, seenHash: string, actor: Actor): Promise<R> {
  const [r, a] = await Promise.all([getReview(id), openApproval(REVIEW_REPLY, id)]);
  if (!r?.suggestedReply || !a) return { ok: false, error: NOT_WAITING };
  return approve(a.id, {
    seenHash,
    current: replySnapshot(r),
    actor,
    apply: async () => {
      const done = await db.update(reviews).set({ reply: r.suggestedReply, repliedAt: new Date(), suggestedReply: null, suggestedByKeyId: null }).where(and(eq(reviews.id, id), eq(reviews.suggestedReply, r.suggestedReply!))).returning({ id: reviews.id });
      return done.length ? { ok: true } : { ok: false, error: NOT_WAITING };
    },
  });
}
export async function declineReviewReply(id: string, reason: string, actor: Actor): Promise<R> {
  const a = await openApproval(REVIEW_REPLY, id);
  if (!a || !(await decline(a.id, reason, actor))) return { ok: false, error: NOT_WAITING };
  await db.update(reviews).set({ suggestedReply: null, suggestedByKeyId: null }).where(eq(reviews.id, id));
  return { ok: true };
}
/** Its requests are declined elsewhere (lib/approvals.ts). */
export async function reviewRepliesOfRevokedKey(keyId: string, tx: Tx): Promise<void> {
  await tx.update(reviews).set({ suggestedReply: null, suggestedByKeyId: null }).where(eq(reviews.suggestedByKeyId, keyId));
}
/** After a crash in the middle of a yes: what was applied is approved, the rest waits again. */
export async function recoverReviewReplies(): Promise<void> {
  await db.execute(sql`update approvals a set status = case when r.suggested_reply is null then 'approved' else 'pending' end from reviews r where a.kind = ${REVIEW_REPLY} and a.status = 'applying' and r.id = a.subject_id`);
}
