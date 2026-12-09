import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { contacts, orders, products, shops, type OrderItem } from "@/db/schema";
import { normalizeEmail } from "@/lib/contacts/service";
import { getShop, shopKeys } from "./connection";
import { attribute, COUNTED } from "./link";
import { enterFlows } from "@/lib/flows/enter";

const FRESH_DAYS = 7;
import { ShopError, wooClient } from "./woo";

export { linkOrders } from "./link";

const cents = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) && Math.abs(n) < 1e13 ? Math.round(n * 100) : null;
};
const when = (v: unknown): Date | null => {
  if (typeof v !== "string" || !v) return null;
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(v) ? v : `${v}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
};
const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const webUrl = (v: unknown) => (typeof v === "string" && /^https?:\/\//i.test(v) ? v.slice(0, 2000) : null);
const extId = z.union([z.number().int().positive(), z.string().regex(/^\d{1,20}$/)]).transform(String);

const productShape = z.object({ id: extId, name: z.string() }).loose();
/** Stores one product as the shop sent it. False for anything that is not a product. */
export async function storeProduct(raw: unknown): Promise<boolean> {
  const p = productShape.safeParse(raw);
  if (!p.success) return false;
  const r = p.data as Record<string, unknown>;
  const images = Array.isArray(r.images) ? (r.images as { src?: unknown }[]) : [];
  const row = { name: p.data.name.trim().slice(0, 300) || `Product ${p.data.id}`, sku: text(r.sku, 200), priceCents: cents(r.price), url: webUrl(r.permalink), image: webUrl(images[0]?.src), status: text(r.status, 40) ?? "publish", updatedAt: new Date() };
  await db.insert(products).values({ externalId: p.data.id, ...row }).onConflictDoUpdate({ target: products.externalId, set: row });
  return true;
}

const onlyId = z.object({ id: extId }).loose();
/** The shop deleted it or put it in the trash: it no longer counts anywhere. */
export async function removeOrder(raw: unknown): Promise<boolean> {
  const p = onlyId.safeParse(raw);
  if (p.success) await db.delete(orders).where(eq(orders.externalId, p.data.id));
  return p.success;
}
export async function removeProduct(raw: unknown): Promise<boolean> {
  const p = onlyId.safeParse(raw);
  if (p.success) await db.delete(products).where(eq(products.externalId, p.data.id));
  return p.success;
}

const orderShape = z.object({ id: extId, status: z.string().min(1).max(40) }).loose();
/** Stores one order as the shop sent it, joins it to the contact with that address and credits a campaign. False for anything that is not an order. */
export async function storeOrder(raw: unknown): Promise<boolean> {
  const o = orderShape.safeParse(raw);
  if (!o.success) return false;
  if (o.data.status === "trash") return removeOrder(raw);
  const r = o.data as Record<string, unknown>;
  const placedAt = when(r.date_created_gmt) ?? when(r.date_created);
  const totalCents = cents(r.total);
  if (!placedAt || totalCents === null) return false;
  const email = normalizeEmail(String((r.billing as { email?: unknown } | undefined)?.email ?? ""));
  const items: OrderItem[] = (Array.isArray(r.line_items) ? (r.line_items as Record<string, unknown>[]) : []).slice(0, 200).map((i) => ({
    productId: String(i.product_id ?? ""),
    name: text(i.name, 300) ?? "",
    sku: text(i.sku, 200) ?? undefined,
    quantity: Math.max(0, Math.min(100_000, Math.round(Number(i.quantity) || 0))),
    totalCents: cents(i.total) ?? 0,
  }));
  const [contact] = email ? await db.select({ id: contacts.id }).from(contacts).where(eq(contacts.email, email)) : [];
  const row = { number: text(r.number, 60) ?? o.data.id, email, status: o.data.status, totalCents, currency: text(r.currency, 3)?.toUpperCase() ?? "EUR", placedAt, items };
  const [before] = await db.select({ status: orders.status }).from(orders).where(eq(orders.externalId, o.data.id));
  const [saved] = await db
    .insert(orders)
    .values({ externalId: o.data.id, contactId: contact?.id ?? null, ...row })
    // An order already joined to a contact stays joined, whatever address a later change carries.
    .onConflictDoUpdate({ target: orders.externalId, set: { ...row, contactId: sql`coalesce(${orders.contactId}, ${contact?.id ?? null}::uuid)` } })
    .returning({ id: orders.id, contactId: orders.contactId });
  await attribute([saved.id]);
  // A fresh order that just became paid starts the order flows. Old orders copied from the shop do not.
  const counts = (s: string) => (COUNTED as readonly string[]).includes(s);
  if (saved.contactId && counts(row.status) && !(before && counts(before.status)) && Date.now() - placedAt.getTime() < FRESH_DAYS * 86_400_000) await enterFlows({ type: "order_placed" }, saved.contactId);
  return true;
}

type Kind = "products" | "orders";
const PER_PAGE = 100;
const modified = (row: unknown) => (row && typeof row === "object" && typeof (row as { date_modified_gmt?: unknown }).date_modified_gmt === "string" ? (row as { date_modified_gmt: string }).date_modified_gmt : "");
/** One second earlier: two changes in the same second must not hide each other. */
const justBefore = (cursor: string) => new Date(new Date(`${cursor}Z`).getTime() - 1000).toISOString().slice(0, 19);

/**
 * Copies what changed in the shop since last time: products first, then orders, oldest change first.
 * Stops after `maxPages` requests and says there is more, so one job never runs long.
 */
const FIELDS = {
  products: "id,name,sku,price,permalink,images,status,date_modified_gmt",
  orders: "id,number,status,currency,total,date_created_gmt,date_created,date_modified_gmt,billing,line_items",
};
const TOO_OLD = 'This shop ignores the question "what changed since". Update WooCommerce to version 5.8 or newer.';

export async function syncShop(opts: { maxPages?: number; timeoutMs?: number } = {}): Promise<{ ok: true; products: number; orders: number; more: boolean } | { ok: false; error: string }> {
  const shop = await getShop();
  if (!shop) return { ok: false, error: "No shop is connected." };
  let pagesLeft = opts.maxPages ?? 20;
  const done = { products: 0, orders: 0 };
  let more = false;
  try {
    const woo = wooClient(await shopKeys(shop), { timeoutMs: opts.timeoutMs });
    for (const kind of ["products", "orders"] as Kind[]) {
      const column = kind === "products" ? "productsCursor" : "ordersCursor";
      const pageColumn = kind === "products" ? "productsPage" : "ordersPage";
      let cursor = shop[column] && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(shop[column]) ? shop[column] : null;
      let page = Math.max(1, shop[pageColumn]);
      for (;;) {
        if (pagesLeft <= 0) {
          more = true;
          break;
        }
        pagesLeft--;
        const from = cursor ? justBefore(cursor) : null;
        const rows = await woo.get<unknown[]>(`/${kind}`, { per_page: PER_PAGE, page, orderby: "modified", order: "asc", dates_are_gmt: "true", _fields: FIELDS[kind], ...(kind === "orders" ? { status: "any" } : {}), ...(from ? { modified_after: from } : {}) });
        if (!Array.isArray(rows)) throw new ShopError("That address did not answer like a WooCommerce shop.");
        let newest = cursor ?? "";
        for (const row of rows) {
          const m = modified(row);
          // An old WooCommerce ignores "changed since" and sends everything, every time.
          if (from && m && m < from) throw new ShopError(TOO_OLD);
          const ok = kind === "products" ? await storeProduct(row) : await storeOrder(row);
          if (ok && (!cursor || m > cursor)) done[kind]++;
          if (m > newest) newest = m;
        }
        const advanced = newest !== (cursor ?? "");
        // A full page that did not move the clock on: everything in it changed in the same second. Read on by page,
        // and remember the page, so a run that stops here goes on from here.
        page = rows.length < PER_PAGE || advanced ? 1 : page + 1;
        if (advanced) cursor = newest;
        await db.update(shops).set({ [column]: cursor, [pageColumn]: page }).where(eq(shops.id, shop.id));
        if (rows.length < PER_PAGE) break;
      }
      if (more) break;
    }
  } catch (e) {
    const error = e instanceof ShopError ? e.message : "Copying from the shop failed.";
    if (!(e instanceof ShopError)) console.error("[shop] sync failed", e instanceof Error ? e.message : e);
    await db.update(shops).set({ lastError: error }).where(eq(shops.id, shop.id));
    return { ok: false, error };
  }
  await db.update(shops).set({ lastSyncAt: new Date(), lastError: null }).where(eq(shops.id, shop.id));
  return { ok: true, ...done, more };
}
