// Medusa v2 through its Admin API, with a secret API key. Amounts are in whole units (12.5 is 12.50).
// Changes arrive with the regular copy.
import { normalizeEmail } from "@/lib/contacts/service";
import type { OrderItem } from "@/db/schema";
import { categoriesOf, cents, idOf, nameOf, placeOf, productPage, quantity, secondBefore, ShopError, shopFetch, text, trackingOf, webAddress, webUrl, when, type ShopConnector, type ShopKeys, type ShopOrder, type ShopProduct } from "./types";
import { m } from "@/lib/i18n/translate";

const REFUSED = m("Medusa refused this secret API key. Check it in Settings → Secret API Keys.");
const NOT_MEDUSA = m("That address did not answer like a Medusa server. Use the address of the Medusa backend, not the shop's storefront.");

function normalizeUrl(input: string): { ok: true; url: string } | { ok: false; error: string } {
  const a = webAddress(input, "https://api.shop.example.com");
  if (!a.ok) return a;
  return { ok: true, url: `${a.url.origin}${a.url.pathname.replace(/\/+$/, "").replace(/\/(app|admin)$/, "")}` };
}

async function get(k: ShopKeys, path: string, params: Record<string, string | number> = {}): Promise<Record<string, unknown>> {
  const u = new URL(`${k.url}${path}`);
  for (const [n, v] of Object.entries(params)) u.searchParams.set(n, String(v));
  const body = await shopFetch(u, { headers: { authorization: `Basic ${k.secret}`, accept: "application/json" } }, { refused: REFUSED, notShop: NOT_MEDUSA });
  if (!body || typeof body !== "object") throw new ShopError(NOT_MEDUSA);
  return body as Record<string, unknown>;
}

/** Medusa's order and payment states, in WooCommerce's words. */
function statusOf(status: string, payment: string): string {
  if (status === "canceled") return "cancelled";
  if (payment === "refunded") return "refunded";
  if (["captured", "partially_refunded"].includes(payment)) return status === "completed" ? "completed" : "processing";
  if (["authorized", "partially_authorized", "partially_captured"].includes(payment)) return "on-hold";
  if (status === "completed") return "completed";
  return "pending";
}

type Row = Record<string, unknown>;
function productOf(r: Row, k: ShopKeys, currency: string): ShopProduct | null {
  const id = idOf(r.id);
  if (!id) return null;
  const v = (Array.isArray(r.variants) ? (r.variants as Row[]) : [])[0];
  const prices = Array.isArray(v?.prices) ? (v.prices as Row[]) : [];
  const price = prices.find((p) => String(p.currency_code ?? "").toUpperCase() === currency);
  const groups = [...(Array.isArray(r.categories) ? r.categories : []), ...(r.collection ? [{ name: (r.collection as Row).title }] : [])];
  return { externalId: id, categories: "categories" in r || "collection" in r ? categoriesOf(groups) : undefined, name: text(r.title, 300) ?? `Product ${id}`, sku: text(v?.sku, 200), priceCents: price ? cents(price.amount) : null, url: productPage(k.storefront, r.handle), image: webUrl(r.thumbnail), status: r.status === "published" ? "publish" : String(r.status ?? "draft").slice(0, 40) };
}
const address = (a: unknown) => ({ country: (a as Row | null)?.country_code, city: (a as Row | null)?.city });
function orderOf(r: Row): ShopOrder | null {
  const id = idOf(r.id);
  const placedAt = when(r.created_at);
  const totalCents = cents(r.total);
  if (!id || !placedAt || totalCents === null || r.status === "draft") return null;
  const items: OrderItem[] = (Array.isArray(r.items) ? (r.items as Row[]) : []).slice(0, 200).map((i) => ({
    productId: idOf(i.product_id) ?? "",
    name: text(i.title ?? i.product_title, 300) ?? "",
    sku: text(i.variant_sku, 200) ?? undefined,
    quantity: quantity(i.quantity),
    totalCents: cents(i.total) ?? 0,
  }));
  const list = (v: unknown) => (Array.isArray(v) ? (v as Row[]) : []);
  const to = (r.shipping_address ?? r.billing_address ?? {}) as Row;
  const label = list(r.fulfillments).flatMap((f) => list(f.labels))[0];
  const status = statusOf(String(r.status ?? ""), String(r.payment_status ?? ""));
  const back = list(r.payment_collections).reduce((n, p) => n + (cents(p.refunded_amount) ?? 0), 0);
  const gone = String(r.fulfillment_status ?? "");
  return {
    externalId: id,
    number: text(r.display_id, 60) ?? id,
    email: normalizeEmail(String(r.email ?? "")),
    status,
    totalCents,
    currency: text(r.currency_code, 3)?.toUpperCase() ?? "EUR",
    placedAt,
    items,
    // "fulfilled" is only packed in Medusa.
    stage: gone === "delivered" ? "delivered" : ["shipped", "partially_shipped", "partially_delivered"].includes(gone) ? "shipped" : "none",
    refundedCents: back || (status === "refunded" ? totalCents : 0),
    tracking: label ? trackingOf(label.tracking_number, label.tracking_url, null) : undefined,
    ...placeOf(address(r.shipping_address), address(r.billing_address)),
    ...nameOf(to.first_name, to.last_name),
  };
}

const FIELDS = {
  products: "id,title,handle,status,thumbnail,updated_at,*variants,*variants.prices,*categories,*collection",
  orders: "id,display_id,email,status,payment_status,currency_code,total,created_at,updated_at,*items,fulfillment_status,*fulfillments,*fulfillments.labels,*payment_collections,*shipping_address,*billing_address",
};

async function storeCurrency(k: ShopKeys): Promise<string> {
  const d = await get(k, "/admin/stores", { fields: "id,*supported_currencies" });
  const stores = Array.isArray(d.stores) ? (d.stores as Row[]) : null;
  if (!stores) throw new ShopError(NOT_MEDUSA);
  const list = (stores[0]?.supported_currencies as Row[] | undefined) ?? [];
  const main = list.find((c) => c.is_default) ?? list[0];
  const code = String(main?.currency_code ?? "").toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : "EUR";
}
const tg = globalThis as unknown as { __inboxmillMedusaCurrency?: Map<string, string> };
const currencies = (tg.__inboxmillMedusaCurrency ??= new Map());

export const medusa: ShopConnector = {
  platform: "medusa",
  label: "Medusa",
  normalizeUrl,
  async check(k) {
    const currency = await storeCurrency(k);
    currencies.set(k.url, currency);
    return { currency };
  },
  async list(k, kind, { cursor, offset, limit }) {
    const d = await get(k, `/admin/${kind}`, { fields: FIELDS[kind], order: "updated_at", limit, offset, ...(cursor ? { "updated_at[$gt]": secondBefore(cursor) } : {}) });
    const rows = d[kind];
    if (!Array.isArray(rows)) throw new ShopError(NOT_MEDUSA);
    // A product's price is the one in the store's own currency.
    let currency = currencies.get(k.url);
    if (kind === "products" && !currency) currencies.set(k.url, (currency = await storeCurrency(k)));
    return (rows as Row[]).map((r) => ({ item: kind === "products" ? productOf(r, k, currency ?? "EUR") : orderOf(r), modified: typeof r.updated_at === "string" ? r.updated_at : "" }));
  },
};
