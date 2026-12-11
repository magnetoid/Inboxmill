import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { contacts, orders, products, shops } from "@/db/schema";
import { getShop, shopKeys } from "./connection";
import { shopConnector } from "./connectors";
import { attribute, COUNTED } from "./link";
import { enterFlows } from "@/lib/flows/enter";
import { PER_PAGE, ShopError, type Kind, type ShopOrder, type ShopProduct } from "./types";
import { wooIdOf, wooOrderOf, wooProductOf } from "./woo";
import { m } from "@/lib/i18n/translate";

export { linkOrders } from "./link";

const FRESH_DAYS = 7;

/** Stores one product, whichever shop it came from. */
export async function saveProduct(p: ShopProduct): Promise<void> {
  const row = { name: p.name, sku: p.sku, priceCents: p.priceCents, url: p.url, image: p.image, status: p.status, updatedAt: new Date() };
  const inStock = p.inStock ?? null;
  await db
    .insert(products)
    .values({ externalId: p.externalId, inStock, ...row })
    .onConflictDoUpdate({
      target: products.externalId,
      // Two cuts within two days count as one, from the first price.
      // What changed is worked out in the update itself, from the row as it stands: the flows for restocks and price drops live on it.
      set: {
        ...row,
        inStock: sql`coalesce(excluded.in_stock, ${products.inStock})`,
        restockedAt: sql`case when ${products.inStock} = false and excluded.in_stock then now() else ${products.restockedAt} end`,
        priceBeforeCents: sql`case when excluded.price_cents < ${products.priceCents} and ${products.priceDroppedAt} > now() - interval '2 days' then greatest(${products.priceBeforeCents}, ${products.priceCents}) when excluded.price_cents < ${products.priceCents} then ${products.priceCents} when excluded.price_cents = ${products.priceCents} then ${products.priceBeforeCents} end`,
        priceDroppedAt: sql`case when excluded.price_cents < ${products.priceCents} then now() when excluded.price_cents = ${products.priceCents} then ${products.priceDroppedAt} end`,
      },
    });
}

/** The shop deleted it or put it in the trash: it no longer counts anywhere. */
export async function deleteOrder(externalId: string): Promise<void> {
  await db.delete(orders).where(eq(orders.externalId, externalId));
}
export async function deleteProduct(externalId: string): Promise<void> {
  await db.delete(products).where(eq(products.externalId, externalId));
}

/** Stores one order, joins it to the contact with that address and credits a campaign. */
export async function saveOrder(o: ShopOrder): Promise<void> {
  if (o.status === "trash") return deleteOrder(o.externalId);
  const [contact] = o.email ? await db.select({ id: contacts.id }).from(contacts).where(eq(contacts.email, o.email)) : [];
  const row = { number: o.number, email: o.email, status: o.status, totalCents: o.totalCents, currency: o.currency, placedAt: o.placedAt, items: o.items };
  const [before] = await db.select({ status: orders.status }).from(orders).where(eq(orders.externalId, o.externalId));
  const [saved] = await db
    .insert(orders)
    .values({ externalId: o.externalId, contactId: contact?.id ?? null, ...row })
    // An order already joined to a contact stays joined, whatever address a later change carries.
    .onConflictDoUpdate({ target: orders.externalId, set: { ...row, contactId: sql`coalesce(${orders.contactId}, ${contact?.id ?? null}::uuid)` } })
    .returning({ id: orders.id, contactId: orders.contactId });
  await attribute([saved.id]);
  // A fresh order that just became paid starts the order flows. Old orders copied from the shop do not.
  const counts = (s: string) => (COUNTED as readonly string[]).includes(s);
  if (saved.contactId && counts(row.status) && !(before && counts(before.status)) && Date.now() - o.placedAt.getTime() < FRESH_DAYS * 86_400_000) await enterFlows({ type: "order_placed" }, saved.contactId);
}

// WooCommerce's own shapes, as its webhooks and older callers send them. False for anything that is not one.
export async function storeProduct(raw: unknown): Promise<boolean> {
  const p = wooProductOf(raw);
  if (p) await saveProduct(p);
  return !!p;
}
export async function storeOrder(raw: unknown): Promise<boolean> {
  const o = wooOrderOf(raw);
  if (o) await saveOrder(o);
  return !!o;
}
export async function removeOrder(raw: unknown): Promise<boolean> {
  const id = wooIdOf(raw);
  if (id) await deleteOrder(id);
  return !!id;
}
export async function removeProduct(raw: unknown): Promise<boolean> {
  const id = wooIdOf(raw);
  if (id) await deleteProduct(id);
  return !!id;
}

/**
 * Copies what changed in the shop since last time: products first, then orders, oldest change first.
 * Stops after `maxPages` requests and says there is more, so one job never runs long.
 */
export async function syncShop(opts: { maxPages?: number; timeoutMs?: number } = {}): Promise<{ ok: true; products: number; orders: number; more: boolean } | { ok: false; error: string }> {
  const shop = await getShop();
  if (!shop) return { ok: false, error: m("No shop is connected.") };
  const connector = shopConnector(shop.kind);
  let pagesLeft = opts.maxPages ?? 20;
  const done = { products: 0, orders: 0 };
  let more = false;
  try {
    const keys = await shopKeys(shop);
    for (const kind of ["products", "orders"] as Kind[]) {
      const column = kind === "products" ? "productsCursor" : "ordersCursor";
      const pageColumn = kind === "products" ? "productsPage" : "ordersPage";
      let cursor = shop[column] || null;
      let page = Math.max(1, shop[pageColumn]);
      const size = connector.pageSize?.[kind] ?? PER_PAGE;
      for (;;) {
        if (pagesLeft <= 0) {
          more = true;
          break;
        }
        pagesLeft--;
        const rows = await connector.list(keys, kind, { cursor, offset: (page - 1) * size, limit: size, timeoutMs: opts.timeoutMs });
        let newest = cursor ?? "";
        for (const { item, modified } of rows) {
          if (item) {
            if (kind === "products") await saveProduct(item as ShopProduct);
            else await saveOrder(item as ShopOrder);
            if (!cursor || modified > cursor) done[kind]++;
          }
          if (modified > newest) newest = modified;
        }
        const advanced = newest !== (cursor ?? "");
        // A full page that did not move the clock on: everything in it changed in the same second. Read on by page,
        // and remember the page, so a run that stops here goes on from here.
        page = rows.length < size || advanced ? 1 : page + 1;
        if (advanced) cursor = newest;
        await db.update(shops).set({ [column]: cursor, [pageColumn]: page }).where(eq(shops.id, shop.id));
        if (rows.length < size) break;
      }
      if (more) break;
    }
  } catch (e) {
    const error = e instanceof ShopError ? e.message : m("Copying from the shop failed.");
    if (!(e instanceof ShopError)) console.error("[shop] sync failed", e instanceof Error ? e.message : e);
    await db.update(shops).set({ lastError: error }).where(eq(shops.id, shop.id));
    return { ok: false, error };
  }
  await db.update(shops).set({ lastSyncAt: new Date(), lastError: null }).where(eq(shops.id, shop.id));
  return { ok: true, ...done, more };
}
