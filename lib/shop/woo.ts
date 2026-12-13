import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { normalizeEmail } from "@/lib/contacts/service";
import type { OrderItem } from "@/db/schema";
import { categoriesOf, cents, left, nameOf, placeOf, quantity, CodeTaken, ShopError, shopFetch, text, TOO_SLOW, trackingOf, webAddress, webUrl, when, type ShopConnector, type ShopKeys, type ShopOrder, type ShopProduct } from "./types";
import { m } from "@/lib/i18n/translate";

export { ShopError, TOO_SLOW, type ShopKeys };
export const NOT_A_SHOP = m("That address did not answer like a WooCommerce shop.");
const REFUSED = m("The shop refused these keys. Check the consumer key and secret.");
const TOO_OLD = m('This shop ignores the question "what changed since". Update WooCommerce to version 5.8 or newer.');

/** The shop's address as stored: no trailing slash. HTTPS only, except on this machine for development. */
export function normalizeShopUrl(input: string): { ok: true; url: string } | { ok: false; error: string } {
  const a = webAddress(input, "https://shop.example.com");
  return a.ok ? { ok: true, url: `${a.url.origin}${a.url.pathname.replace(/\/+$/, "")}` } : a;
}

/** Calls the shop's WooCommerce REST API. Throws ShopError with a plain message. */
export function wooClient(k: ShopKeys, opts: { timeoutMs?: number } = {}) {
  const auth = `Basic ${Buffer.from(`${k.key}:${k.secret}`).toString("base64")}`;
  async function call<T>(method: "GET" | "POST", path: string, params: Record<string, string | number> = {}, body?: unknown): Promise<T> {
    const u = new URL(`${k.url}/wp-json/wc/v3${path}`);
    for (const [name, v] of Object.entries(params)) u.searchParams.set(name, String(v));
    return (await shopFetch(
      u,
      { method, headers: { authorization: auth, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, timeoutMs: opts.timeoutMs },
      { refused: REFUSED, notShop: NOT_A_SHOP },
    )) as T;
  }
  return {
    get: <T>(path: string, params?: Record<string, string | number>) => call<T>("GET", path, params),
    post: <T>(path: string, body: unknown) => call<T>("POST", path, {}, body),
  };
}

/** WooCommerce signs each webhook body: base64 of HMAC-SHA256 with the webhook's secret. */
export function verifyWebhook(raw: string, signature: string | null, secret: string): boolean {
  if (!signature) return false;
  const want = Buffer.from(createHmac("sha256", secret).update(raw).digest("base64"));
  const given = Buffer.from(signature.trim());
  return given.length === want.length && timingSafeEqual(given, want);
}

const extId = z.union([z.number().int().positive(), z.string().regex(/^\d{1,20}$/)]).transform(String);
const productShape = z.object({ id: extId, name: z.string() }).loose();
const orderShape = z.object({ id: extId, status: z.string().min(1).max(40) }).loose();
const onlyId = z.object({ id: extId }).loose();

/** A WooCommerce product as Inboxmill keeps it. Null for anything that is not a product. */
export function wooProductOf(raw: unknown): ShopProduct | null {
  const p = productShape.safeParse(raw);
  if (!p.success) return null;
  const r = p.data as Record<string, unknown>;
  const images = Array.isArray(r.images) ? (r.images as { src?: unknown }[]) : [];
  return { externalId: p.data.id, name: p.data.name.trim().slice(0, 300) || `Product ${p.data.id}`, sku: text(r.sku, 200), priceCents: cents(r.price), url: webUrl(r.permalink), image: webUrl(images[0]?.src), status: text(r.status, 40) ?? "publish", categories: categoriesOf(r.categories), ...(typeof r.stock_status === "string" ? { inStock: r.stock_status !== "outofstock" } : {}), ...("stock_quantity" in r ? { stock: r.backorders_allowed === true ? null : left(r.stock_quantity) } : {}) };
}

type Row = Record<string, unknown>;
/** Shipping plugins add these order statuses. They are paid orders, further on. */
const SHIPPED = new Set(["completed", "shipped", "partial-shipped"]);
/** The first parcel, as the shipment tracking plugins keep it on the order. */
function wooTracking(meta: unknown) {
  const items = (Array.isArray(meta) ? (meta as Row[]) : []).find((x) => x?.key === "_wc_shipment_tracking_items")?.value;
  const i = Array.isArray(items) ? (items[0] as Row | undefined) : undefined;
  return i ? trackingOf(i.tracking_number, i.custom_tracking_link || i.tracking_link, i.custom_tracking_provider || i.tracking_provider) : undefined;
}
/** A WooCommerce order as Inboxmill keeps it. Null for anything that is not an order. */
export function wooOrderOf(raw: unknown): ShopOrder | null {
  const o = orderShape.safeParse(raw);
  if (!o.success) return null;
  const r = o.data as Record<string, unknown>;
  const placedAt = when(r.date_created_gmt) ?? when(r.date_created);
  const totalCents = cents(r.total);
  if (o.data.status === "trash") return { externalId: o.data.id, number: o.data.id, email: null, status: "trash", totalCents: 0, currency: "EUR", placedAt: placedAt ?? new Date(), items: [] };
  if (!placedAt || totalCents === null) return null;
  const items: OrderItem[] = (Array.isArray(r.line_items) ? (r.line_items as Record<string, unknown>[]) : []).slice(0, 200).map((i) => ({
    productId: String(i.product_id ?? ""),
    name: text(i.name, 300) ?? "",
    sku: text(i.sku, 200) ?? undefined,
    quantity: quantity(i.quantity),
    totalCents: cents(i.total) ?? 0,
  }));
  const billing = (r.billing ?? {}) as Row;
  const email = normalizeEmail(String(billing.email ?? ""));
  const stage = o.data.status === "delivered" ? "delivered" : SHIPPED.has(o.data.status) ? "shipped" : "none";
  const back = (Array.isArray(r.refunds) ? (r.refunds as Row[]) : []).reduce((n, x) => n + Math.abs(Number(x?.total) || 0), 0);
  return { externalId: o.data.id, number: text(r.number, 60) ?? o.data.id, email, status: stage === "none" ? o.data.status : "completed", totalCents, currency: text(r.currency, 3)?.toUpperCase() ?? "EUR", placedAt, items, stage, refundedCents: Math.round(back * 100), tracking: wooTracking(r.meta_data), ...placeOf((r.shipping ?? {}) as Row, billing), ...nameOf(billing.first_name, billing.last_name) };
}
export const wooIdOf = (raw: unknown): string | null => {
  const p = onlyId.safeParse(raw);
  return p.success ? p.data.id : null;
};

const FIELDS = {
  products: "id,name,sku,price,permalink,images,status,stock_status,stock_quantity,backorders_allowed,categories,date_modified_gmt",
  orders: "id,number,status,currency,total,date_created_gmt,date_created,date_modified_gmt,billing,shipping,line_items,refunds,meta_data",
};
const TOPICS = ["order.created", "order.updated", "order.deleted", "product.created", "product.updated", "product.deleted"] as const;
/** WooCommerce writes change times without a zone: "2026-11-20T10:00:00", in GMT when asked for _gmt. */
const WOO_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/;
/** One second earlier: two changes in the same second must not hide each other. */
const justBefore = (cursor: string) => new Date(new Date(`${cursor}Z`).getTime() - 1000).toISOString().slice(0, 19);
const modifiedOf = (row: unknown) => (row && typeof row === "object" && typeof (row as { date_modified_gmt?: unknown }).date_modified_gmt === "string" ? (row as { date_modified_gmt: string }).date_modified_gmt : "");

export const woocommerce: ShopConnector = {
  platform: "woocommerce",
  label: "WooCommerce",
  normalizeUrl: normalizeShopUrl,
  async check(k) {
    const woo = wooClient(k);
    if (!Array.isArray(await woo.get("/products", { per_page: 1 }))) throw new ShopError(NOT_A_SHOP);
    const c = await woo.get<{ value?: unknown }>("/settings/general/woocommerce_currency").catch(() => null);
    return { currency: c && typeof c.value === "string" && /^[A-Z]{3}$/.test(c.value) ? c.value : "EUR" };
  },
  async list(k, kind, { cursor, offset, limit, timeoutMs }) {
    const from = cursor && WOO_TIME.test(cursor) ? justBefore(cursor) : null;
    const rows = await wooClient(k, { timeoutMs }).get<unknown[]>(`/${kind}`, {
      per_page: limit,
      page: Math.floor(offset / limit) + 1,
      orderby: "modified",
      order: "asc",
      dates_are_gmt: "true",
      _fields: FIELDS[kind],
      ...(kind === "orders" ? { status: "any" } : {}),
      ...(from ? { modified_after: from } : {}),
    });
    if (!Array.isArray(rows)) throw new ShopError(NOT_A_SHOP);
    return rows.map((row) => {
      const modified = modifiedOf(row);
      // An old WooCommerce ignores "changed since" and sends everything, every time.
      if (from && modified && modified < from) throw new ShopError(TOO_OLD);
      return { item: kind === "products" ? wooProductOf(row) : wooOrderOf(row), modified };
    });
  },
  async createCoupon(k, c) {
    const made = wooClient(k).post("/coupons", {
      code: c.code,
      discount_type: c.type === "percent" ? "percent" : "fixed_cart",
      amount: String(c.amount),
      usage_limit_per_user: 1,
      ...(c.once ? { usage_limit: 1 } : {}),
      // In UTC: a plain date_expires is read in the shop's own time zone.
      ...(c.expiresAt ? { date_expires_gmt: c.expiresAt.toISOString().slice(0, 19) } : {}),
      description: c.title,
    });
    await made.catch((e) => {
      throw e instanceof ShopError && e.code === "woocommerce_rest_coupon_code_already_exists" ? new CodeTaken(e.message) : e;
    });
  },
  webhooks: {
    async register(k, url, secret) {
      const woo = wooClient(k);
      try {
        const existing = await woo.get<{ topic?: string; delivery_url?: string }[]>("/webhooks", { per_page: 100 });
        const have = new Set((Array.isArray(existing) ? existing : []).filter((h) => h.delivery_url === url).map((h) => h.topic));
        for (const topic of TOPICS) if (!have.has(topic)) await woo.post("/webhooks", { name: `Inboxmill: ${topic}`, topic, delivery_url: url, secret, status: "active" });
        return true;
      } catch {
        return false;
      }
    },
    secret: (_k, made) => made,
    verify: (raw, headers, secret) => verifyWebhook(raw, headers.get("x-wc-webhook-signature"), secret),
    parse(headers, body) {
      const topic = headers.get("x-wc-webhook-topic") ?? "";
      const kind = topic.startsWith("order.") ? "order" : topic.startsWith("product.") ? "product" : null;
      if (!kind) return null;
      if (topic.endsWith(".deleted")) {
        const id = wooIdOf(body);
        return id ? { kind, remove: id } : null;
      }
      if (kind === "order") {
        const item = wooOrderOf(body);
        return item ? (item.status === "trash" ? { kind, remove: item.externalId } : { kind, item }) : null;
      }
      const item = wooProductOf(body);
      return item ? { kind, item } : null;
    },
  },
};
