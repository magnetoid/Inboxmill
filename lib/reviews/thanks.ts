// A discount code for writing a review: one for each order, whatever the stars. Made in the shop when the first review is written.
import { and, eq, isNull, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { reviews, reviewThanks } from "@/db/schema";
import { makeCode } from "@/lib/campaigns/coupons";
import { getShop, shopKeys } from "@/lib/shop/connection";
import { shopConnector } from "@/lib/shop/connectors";
import { CodeTaken } from "@/lib/shop/types";
import { getReviewSettings } from "./settings";

export type ThankYou = { code: string; expiresAt: Date };

/** `created_at` says when the shop was last asked. Longer than a shop is waited for (45 s, lib/shop/types.ts): then the request that asked is gone, and the next one tries the same code. */
const ASKING_MS = 90_000;
/** The code another request is making, if it is ready within a few seconds. */
async function madeSoon(orderId: string): Promise<ThankYou | null> {
  for (let i = 0; i < 10; i++) {
    if (i) await new Promise((r) => setTimeout(r, 500));
    const [row] = await db.select().from(reviewThanks).where(eq(reviewThanks.orderId, orderId));
    if (!row) return null;
    if (row.madeAt) return { code: row.code, expiresAt: row.expiresAt };
  }
  return null;
}

/** The code of this order, made now if there is none yet. Null when the owner gives none, nothing was written, or the shop does not answer. */
export async function thankFor(orderId: string): Promise<ThankYou | null> {
  try {
    const [had] = await db.select().from(reviewThanks).where(eq(reviewThanks.orderId, orderId));
    if (had?.madeAt) return { code: had.code, expiresAt: had.expiresAt };
    const { thanks } = await getReviewSettings();
    if (!thanks || !(await db.$count(reviews, eq(reviews.orderId, orderId)))) return null;
    const shop = await getShop();
    const make = shop && shopConnector(shop.kind).createCoupon;
    if (!make) return null;
    const expiresAt = new Date(Date.now() + thanks.days * 86_400_000);
    // Written down before the shop is asked, so when its answer is lost the same code is tried again.
    const [fresh] = await db.insert(reviewThanks).values({ orderId, code: makeCode("THANKS"), expiresAt }).onConflictDoNothing().returning();
    // Only one request asks the shop at a time, or each would take the other's code for a stranger's.
    const [again] = fresh ? [] : await db.update(reviewThanks).set({ createdAt: new Date() }).where(and(eq(reviewThanks.orderId, orderId), isNull(reviewThanks.madeAt), lt(reviewThanks.createdAt, new Date(Date.now() - ASKING_MS)))).returning();
    const row = fresh ?? again;
    if (!row) return await madeSoon(orderId);
    let ends = expiresAt;
    try {
      await make(await shopKeys(shop), { code: row.code, type: thanks.type, amount: thanks.amount, expiresAt, once: true, title: "Inboxmill: review" });
    } catch (e) {
      if (!(e instanceof CodeTaken)) {
        // The next request may ask at once.
        await db.update(reviewThanks).set({ createdAt: new Date(0) }).where(and(eq(reviewThanks.id, row.id), isNull(reviewThanks.madeAt)));
        throw e;
      }
      if (fresh) {
        // Someone else's code by chance. The next look makes another one.
        await db.delete(reviewThanks).where(eq(reviewThanks.id, row.id));
        return null;
      }
      ends = row.expiresAt;
    }
    await db.update(reviewThanks).set({ madeAt: sql`now()`, expiresAt: ends }).where(and(eq(reviewThanks.id, row.id), isNull(reviewThanks.madeAt)));
    return { code: row.code, expiresAt: ends };
  } catch (e) {
    console.error("[reviews] no thank-you code", e instanceof Error ? e.message : e);
    return null;
  }
}
