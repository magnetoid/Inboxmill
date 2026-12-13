// What the shop's own pages show of a product's reviews. Public: only published words, and nothing about who wrote them beyond the name they chose.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { products } from "@/db/schema";
import { formatFor } from "@/lib/format";
import { customerT } from "@/lib/i18n/server";
import { matchProduct } from "@/lib/shop/personal";
import { listReviews, photosOf, reviewStats } from "./service";

const PER_PAGE = 10;
export type SiteReviews = {
  count: number;
  average: number;
  /** Ready to show, in the customers' language. */
  words: { average: string; count: string; label: string; more: string; verified: string; answer: string };
  reviews: { rating: number; label: string; title: string; text: string; author: string; date: string; day: string; photos: string[]; reply: string | null }[];
  more: boolean;
};

/** Page 1 has the newest. Null for a product nobody reviewed, or one the shop does not have. */
export async function siteReviews(product: { id?: string; name?: string; url?: string }, page = 1): Promise<SiteReviews | null> {
  const id = await matchProduct(product);
  if (!id) return null;
  const [p] = await db.select({ externalId: products.externalId }).from(products).where(eq(products.id, id));
  if (!p) return null;
  const filter = { product: p.externalId, status: "published" as const };
  const [stats, rows, t] = await Promise.all([reviewStats(filter), listReviews({ ...filter, limit: PER_PAGE + 1, offset: (page - 1) * PER_PAGE }), customerT()]);
  if (!stats.count || stats.average === null) return null;
  const list = rows.slice(0, PER_PAGE);
  const photos = await photosOf(list);
  const f = formatFor(t.locale);
  const average = f.number(stats.average, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return {
    count: stats.count,
    average: stats.average,
    words: { average, count: t("{n, plural, one {# review} other {# reviews}}", { n: stats.count }), label: t("{n} of 5 stars", { n: average }), more: t("Show more reviews"), verified: t("Verified purchase"), answer: t("Answer from the shop") },
    reviews: list.map((r) => ({
      rating: r.rating,
      label: t("{n} of 5 stars", { n: r.rating }),
      title: r.title,
      text: r.text,
      author: r.author || t("A customer"),
      date: f.date(r.writtenAt, { day: "numeric", month: "long", year: "numeric" }),
      day: r.writtenAt.toISOString().slice(0, 10),
      photos: photos.get(r.id) ?? [],
      reply: r.reply,
    })),
    more: rows.length > PER_PAGE,
  };
}
