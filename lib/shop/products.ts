import { and, eq, ilike } from "drizzle-orm";
import { db } from "@/db";
import { products } from "@/db/schema";
import { getShop } from "./connection";
import { money } from "./stats";

/** Products to put in an email, as the shop last reported them. */
export async function searchProducts(query: string) {
  const like = `%${query.trim().replace(/[\\%_]/g, "\\$&")}%`;
  const rows = await db.select().from(products).where(and(eq(products.status, "publish"), ilike(products.name, like))).orderBy(products.name).limit(30);
  const currency = (await getShop())?.currency ?? "EUR";
  return rows.map((p) => ({ id: p.id, name: p.name, price: p.priceCents === null ? "" : money(p.priceCents, currency), image: p.image, url: p.url }));
}
