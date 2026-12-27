import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { contacts, orders, products, shops } from "@/db/schema";
import { getShop, shopKeys } from "./connection";
import { shopConnector } from "./connectors";
import { attribute, COUNTED } from "./link";
import { enterOrderFlows, orderEndsWaits, type OrderNews } from "@/lib/flows/enter";
import { upsertContact } from "@/lib/contacts/service";
import { PER_PAGE, ShopError, type Kind, type ShopOrder, type ShopProduct } from "./types";
import { wooIdOf, wooOrderOf, wooProductOf } from "./woo";
import { m } from "@/lib/i18n/translate";

export { linkOrders } from "./link";

const FRESH_DAYS = 7;
/** What happens to an order known to Inboxmill is news for this long. */
const KNOWN_DAYS = 90;

/** Stores one product, whichever shop it came from. */
export async function saveProduct(p: ShopProduct): Promise<void> {
  const row = { name: p.name, sku: p.sku, priceCents: p.priceCents, url: p.url, image: p.image, status: p.status, ...(p.categories ? { categories: p.categories } : {}), ...(p.stock !== undefined ? { stock: p.stock } : {}), updatedAt: new Date() };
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
        ...(p.stock !== undefined ? { stockAt: sql`case when excluded.stock is distinct from ${products.stock} then now() else ${products.stockAt} end` } : {}),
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

const counts = (s: string) => (COUNTED as readonly string[]).includes(s);
const STAGES = ["none", "shipped", "delivered"];
type Before = { status: string; stage: string | null; refundedCents: number | null };
/** What the change means for the person, with the rest of the entry key: the same thing about the same order happens once. */
function newsOf(before: Before | undefined, now: { status: string; stage?: string; refundedCents: number; placedAt: Date }): { what: OrderNews; key: string }[] {
  const age = Date.now() - now.placedAt.getTime();
  const fresh = age < FRESH_DAYS * 86_400_000;
  const out: { what: OrderNews; key: string }[] = [];
  // A fresh order that just became paid. Old orders copied from the shop are not news.
  if (fresh && counts(now.status) && !(before && counts(before.status))) out.push({ what: "order_placed", key: "placed" });
  if (before ? age > KNOWN_DAYS * 86_400_000 : !fresh) return out;
  // What was not kept before is only written down now.
  const was = before ? before.stage : "none";
  if (was !== null && now.stage && counts(now.status) && STAGES.indexOf(now.stage) > STAGES.indexOf(was)) out.push(now.stage === "delivered" ? { what: "order_delivered", key: "delivered" } : { what: "order_shipped", key: "shipped" });
  const back = before ? (before.refundedCents ?? (before.status !== "refunded" && now.status === "refunded" ? 0 : null)) : 0;
  if (back !== null && now.refundedCents > back) out.push({ what: "order_refunded", key: `refunded:${now.refundedCents - back}:${now.refundedCents}` });
  // An order nobody paid for that the shop drops was never an order to the person.
  if (before && now.status === "cancelled" && (counts(before.status) || before.status === "on-hold")) out.push({ what: "order_cancelled", key: "cancelled" });
  return out;
}

/** A live flow about orders, meant for buyers who are not subscribed too, starts on one of these. */
async function wantsBuyers(news: OrderNews[]): Promise<boolean> {
  return (await db.execute(sql`select 1 from flows where status = 'live' and transactional and trigger ->> 'type' in (${sql.join(news.map((n) => sql`${n}`), sql`, `)}) limit 1`)).rows.length > 0;
}

/** Stores one order, joins it to the contact with that address and credits a campaign. */
export async function saveOrder(o: ShopOrder): Promise<void> {
  if (o.status === "trash") return deleteOrder(o.externalId);
  const [contact] = o.email ? await db.select({ id: contacts.id }).from(contacts).where(eq(contacts.email, o.email)) : [];
  // Some shops only say "refunded", without an amount: then it is all of it.
  const refundedCents = o.refundedCents || (o.status === "refunded" ? o.totalCents : 0);
  const row = { number: o.number, email: o.email, status: o.status, totalCents: o.totalCents, currency: o.currency, placedAt: o.placedAt, items: o.items, refundedCents, ...(o.stage ? { stage: o.stage } : {}), ...(o.tracking ? { tracking: o.tracking } : {}), ...(o.country ? { country: o.country, city: o.city ?? null } : {}) };
  const [before] = await db.select({ status: orders.status, stage: orders.stage, refundedCents: orders.refundedCents }).from(orders).where(eq(orders.externalId, o.externalId));
  // Its buyer was deleted here (see deleteContact for the made-up address): that address stays, and the order is nobody's, also when they are added again.
  const deleted = sql<boolean>`coalesce(${orders.email} ~ '^deleted-[0-9a-f-]{36}$', false)`;
  const [saved] = await db
    .insert(orders)
    .values({ externalId: o.externalId, contactId: contact?.id ?? null, stage: "none", ...row })
    // An order already joined to a contact stays joined, whatever address a later change carries.
    .onConflictDoUpdate({ target: orders.externalId, set: { ...row, email: sql`case when ${deleted} then ${orders.email} else excluded.email end`, contactId: sql`case when ${deleted} then ${orders.contactId} else coalesce(${orders.contactId}, ${contact?.id ?? null}::uuid) end` } })
    .returning({ id: orders.id, contactId: orders.contactId, deleted });
  await attribute([saved.id]);
  // The moment it counts as paid, not each time the shop sends it again.
  const paid = (status: string | undefined) => (COUNTED as readonly string[]).includes(status ?? "");
  if (saved.contactId && paid(o.status) && !paid(before?.status)) await orderEndsWaits(saved.contactId, saved.id, before ? new Date() : o.placedAt, o.placedAt);
  const news = newsOf(before, { ...row, stage: o.stage });
  if (!news.length) return;
  let who = saved.contactId;
  if (!who && o.email && !saved.deleted && (await wantsBuyers(news.map((n) => n.what)))) who = (await upsertContact({ email: o.email, firstName: o.firstName, lastName: o.lastName, source: "Shop order", customerOnly: true })).contact.id;
  if (who) for (const n of news) await enterOrderFlows(n.what, who, `order:${saved.id}:${n.key}`);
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
