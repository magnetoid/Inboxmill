// Reviews in emails. A block holds which ones the owner chose; their words are read when the email is made, so a review that was
// changed, turned down or deleted since then is not in it.
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { products, reviews } from "@/db/schema";
import { isHttpUrl, type Block, type Leaf } from "@/lib/email/blocks";
import { everyBlock } from "@/lib/email/tree";
import { photosOf } from "./service";

const TEXT = 500;
export type ReviewCard = { id: string; rating: number; title: string; text: string; author: string; product: string; image?: string; url?: string };
/** A reviews block with the reviews in it. Only lib/email/render.tsx reads it; it is never stored. */
export type FilledReviews = Extract<Leaf, { type: "reviews" }> & { items?: ReviewCard[] };

export const reviewsIn = (blocks: Block[]): string[] => [...new Set(everyBlock(blocks).flatMap((b) => (b.type === "reviews" ? b.reviews : [])))];

const short = (s: string) => (s.length <= TEXT ? s : `${s.slice(0, TEXT - 1).replace(/\s+\S*$/, "")}…`);
/** The published ones among these, in this order. */
export async function reviewCards(ids: string[]): Promise<ReviewCard[]> {
  if (!ids.length) return [];
  const rows = await db.select({ r: reviews, image: products.image, url: products.url }).from(reviews).leftJoin(products, eq(products.externalId, reviews.product)).where(and(inArray(reviews.id, ids), eq(reviews.status, "published")));
  const photos = await photosOf(rows.map((x) => x.r));
  return ids.flatMap((id) => {
    const x = rows.find((y) => y.r.id === id);
    if (!x) return [];
    const image = photos.get(id)?.[0] ?? x.image;
    return [{ id, rating: x.r.rating, title: x.r.title, text: short(x.r.text), author: x.r.author, product: x.r.productName, ...(image && isHttpUrl(image) ? { image } : {}), ...(x.url && isHttpUrl(x.url) ? { url: x.url } : {}) }];
  });
}

/** Fills the reviews blocks of an email. One without any published review is left out. */
export async function withReviews(blocks: Block[]): Promise<Block[]> {
  const ids = reviewsIn(blocks);
  if (!ids.length) return blocks;
  const cards = await reviewCards(ids);
  const fill = <B extends Block>(list: B[]): B[] =>
    list.flatMap((b): B[] => {
      if (b.type === "columns") return [{ ...b, columns: b.columns.map((c) => fill(c)) }];
      if (b.type !== "reviews") return [b];
      const items = b.reviews.flatMap((id) => cards.filter((c) => c.id === id));
      return items.length ? [{ ...b, items }] : [];
    });
  return fill(blocks);
}
