import { and, eq, ilike, inArray, sql } from "drizzle-orm";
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

/** What chosen products are called, by their id. */
export async function productNames(ids: string[]): Promise<Record<string, string>> {
  const rows = ids.length ? await db.select({ id: products.id, name: products.name }).from(products).where(inArray(products.id, ids)) : [];
  return Object.fromEntries(rows.map((r) => [r.id, r.name]));
}

/** The names of the shop's categories or collections. */
export async function productCategories(): Promise<string[]> {
  return (await db.execute<{ c: string }>(sql`select distinct c from ${products}, jsonb_array_elements_text(${products.categories}) c order by 1 limit 500`)).rows.map((r) => r.c);
}
