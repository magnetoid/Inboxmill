// Wish lists: a contact's, or a browser's while nobody knows whose it is.
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { products, visitors, wishlistItems, type SiteProduct } from "@/db/schema";
import { emitContact } from "@/lib/events/emit";
import { productOf } from "@/lib/shop/personal";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MOST = 200;
export type Owner = { contactId: string } | { visitorId: string };
const owns = (o: Owner) => ("contactId" in o ? eq(wishlistItems.contactId, o.contactId) : eq(wishlistItems.visitorId, o.visitorId));

/** Whose list a browser writes to. Makes the visitor, if it is a new one. */
export async function ownerOf(visitorId: string): Promise<Owner | null> {
  if (!UUID.test(visitorId)) return null;
  const [v] = await db.insert(visitors).values({ id: visitorId }).onConflictDoUpdate({ target: visitors.id, set: { lastSeenAt: new Date() } }).returning({ contactId: visitors.contactId });
  return v.contactId ? { contactId: v.contactId } : { visitorId };
}

/** The products on a list, by Inboxmill's ids, newest first. */
export const wishedIds = async (o: Owner): Promise<string[]> => (await db.select({ id: wishlistItems.productId }).from(wishlistItems).where(owns(o)).orderBy(sql`${wishlistItems.createdAt} desc`, wishlistItems.id)).map((r) => r.id);

/** Puts products on the list, those the shop sells. One that is on it already keeps its day. Returns how many are new. */
export async function addWishes(o: Owner, ids: string[]): Promise<number> {
  const asked = [...new Set(ids.filter((id) => UUID.test(id)))].slice(0, MOST);
  if (!asked.length) return 0;
  const room = MOST - (await db.$count(wishlistItems, owns(o)));
  const known = room > 0 ? await db.select({ id: products.id, externalId: products.externalId, name: products.name, url: products.url }).from(products).where(and(inArray(products.id, asked), eq(products.status, "publish"))) : [];
  if (!known.length) return 0;
  const made = await db.insert(wishlistItems).values(known.slice(0, room).map((p) => ({ productId: p.id, ...o }))).onConflictDoNothing().returning({ productId: wishlistItems.productId });
  if ("contactId" in o)
    for (const row of made) {
      const p = known.find((x) => x.id === row.productId)!;
      await emitContact("wishlist.added", o.contactId, { product: { id: p.externalId, name: p.name, url: p.url } });
    }
  return made.length;
}

export async function removeWishes(o: Owner, ids: string[]): Promise<void> {
  const asked = ids.filter((id) => UUID.test(id)).slice(0, MOST);
  if (asked.length) await db.delete(wishlistItems).where(and(owns(o), inArray(wishlistItems.productId, asked)));
}

/** Which of the shop's products a page shows, in the order asked. Null for one the shop does not list. */
export async function knownProducts(asked: (SiteProduct | null)[]): Promise<(string | null)[]> {
  if (!asked.length) return [];
  const { rows } = await db.execute<{ n: number; id: string }>(sql`
    select a.n::int as n, p.id from jsonb_array_elements(${JSON.stringify(asked.map((p) => p ?? {}))}::jsonb) with ordinality a (product, n)
    join lateral ${productOf(sql`a.product`)} p on p.status = 'publish'
    where a.product ->> 'id' is not null or a.product ->> 'url' is not null`);
  const found = new Map(rows.map((r) => [r.n, r.id]));
  return asked.map((_, i) => found.get(i + 1) ?? null);
}

/** What is on one contact's list, for the owner and for agents. */
export async function contactWishes(contactId: string, limit = 50): Promise<{ externalId: string; name: string; url: string | null; addedAt: Date }[]> {
  return db.select({ externalId: products.externalId, name: products.name, url: products.url, addedAt: wishlistItems.createdAt }).from(wishlistItems).innerJoin(products, eq(products.id, wishlistItems.productId)).where(eq(wishlistItems.contactId, contactId)).orderBy(sql`${wishlistItems.createdAt} desc`).limit(limit);
}

/** The products most people wait for. Browsers nobody knows count too: a wish is a wish. */
export async function mostWished(limit = 20): Promise<{ productId: string; name: string; url: string | null; image: string | null; people: number; contacts: number; priceCents: number | null; inStock: boolean | null; stock: number | null }[]> {
  const { rows } = await db.execute<{ external_id: string; name: string; url: string | null; image: string | null; people: number; contacts: number; price_cents: string | null; in_stock: boolean | null; stock: number | null }>(sql`
    select p.external_id, p.name, p.url, p.image, p.price_cents, p.in_stock, p.stock, w.people, w.contacts from products p
    join (select product_id, count(*)::int as people, count(contact_id)::int as contacts from wishlist_items group by 1) w on w.product_id = p.id
    order by w.people desc, p.name limit ${limit}`);
  return rows.map((r) => ({ productId: r.external_id, name: r.name, url: r.url, image: r.image, people: r.people, contacts: r.contacts, priceCents: r.price_cents === null ? null : Number(r.price_cents), inStock: r.in_stock, stock: r.stock }));
}

export async function wishCounts(): Promise<{ lists: number; contacts: number }> {
  const { rows } = await db.execute<{ lists: number; contacts: number }>(sql`select count(distinct coalesce(contact_id, visitor_id))::int as lists, count(distinct contact_id)::int as contacts from wishlist_items`);
  return rows[0];
}
