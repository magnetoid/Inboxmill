// Vendure through its Admin API, with an API key (Vendure 3.6 or newer, with "api-key" among its token methods).
// Vendure has no webhooks for this, so changes arrive with the regular copy.
import { normalizeEmail } from "@/lib/contacts/service";
import type { OrderItem } from "@/db/schema";
import { categoriesOf, cents, idOf, nameOf, placeOf, productPage, quantity, secondBefore, ShopError, shopFetch, text, trackingOf, webAddress, webUrl, when, type ShopConnector, type ShopKeys, type ShopOrder, type ShopProduct } from "./types";
import { m } from "@/lib/i18n/translate";

const REFUSED = m("Vendure refused this API key. Check the key, and that the Vendure server allows API keys (Vendure 3.6 or newer).");
const NOT_VENDURE = m("That address did not answer like a Vendure Admin API.");

function normalizeUrl(input: string): { ok: true; url: string } | { ok: false; error: string } {
  const a = webAddress(input, "https://shop.example.com/admin-api");
  if (!a.ok) return a;
  const path = a.url.pathname.replace(/\/+$/, "");
  return { ok: true, url: `${a.url.origin}${path.endsWith("/admin-api") ? path : `${path}/admin-api`}` };
}

type Gql = { data?: Record<string, unknown> | null; errors?: { message?: string; extensions?: { code?: string } }[] };
async function gql<T>(k: ShopKeys, query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const body = (await shopFetch(k.url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json", "vendure-api-key": k.secret }, body: JSON.stringify({ query, variables }) }, { refused: REFUSED, notShop: NOT_VENDURE })) as Gql;
  if (body?.errors?.length) {
    if (body.errors.some((e) => e.extensions?.code === "FORBIDDEN")) throw new ShopError(REFUSED);
    throw new ShopError(`Vendure answered with an error: ${String(body.errors[0].message ?? "unknown").slice(0, 200)}`);
  }
  if (!body?.data) throw new ShopError(NOT_VENDURE);
  return body.data as T;
}

/** Vendure's order states, in WooCommerce's words. An order still being filled or paid for is a cart, not an order. */
const CARTS = new Set(["Created", "Draft", "AddingItems", "ArrangingPayment"]);
function statusOf(state: string): string {
  if (state === "Delivered") return "completed";
  if (state === "Cancelled") return "cancelled";
  if (["PaymentAuthorized", "ArrangingAdditionalPayment"].includes(state)) return "on-hold";
  if (["PaymentSettled", "PartiallyShipped", "Shipped", "PartiallyDelivered", "Modifying"].includes(state)) return "processing";
  return "pending";
}

type Row = Record<string, unknown>;
function productOf(r: Row, k: ShopKeys): ShopProduct | null {
  const id = idOf(r.id);
  if (!id) return null;
  const v = (Array.isArray(r.variants) ? (r.variants as Row[]) : [])[0];
  return {
    externalId: id,
    name: text(r.name, 300) ?? `Product ${id}`,
    sku: text(v?.sku, 200),
    priceCents: cents(v?.priceWithTax, true),
    url: productPage(k.storefront, r.slug),
    image: webUrl((r.featuredAsset as { preview?: unknown } | null)?.preview),
    status: r.enabled === false ? "draft" : "publish",
    categories: categoriesOf(r.collections),
  };
}
const address = (a: unknown) => ({ country: (a as Row | null)?.countryCode, city: (a as Row | null)?.city });
function orderOf(r: Row): ShopOrder | null {
  const id = idOf(r.id);
  const state = String(r.state ?? "");
  const placedAt = when(r.orderPlacedAt) ?? when(r.createdAt);
  const totalCents = cents(r.totalWithTax, true);
  if (!id || CARTS.has(state) || !placedAt || totalCents === null) return null;
  const items: OrderItem[] = (Array.isArray(r.lines) ? (r.lines as Row[]) : []).slice(0, 200).map((l) => {
    const v = (l.productVariant ?? {}) as Row;
    return { productId: idOf((v.product as Row | undefined)?.id) ?? "", name: text(v.name, 300) ?? "", sku: text(v.sku, 200) ?? undefined, quantity: quantity(l.quantity), totalCents: cents(l.linePriceWithTax, true) ?? 0 };
  });
  const customer = (r.customer ?? {}) as Row;
  const parcel = (Array.isArray(r.fulfillments) ? (r.fulfillments as Row[]) : []).find((f) => f.trackingCode);
  const back = (Array.isArray(r.payments) ? (r.payments as Row[]) : [])
    .flatMap((p) => (Array.isArray(p.refunds) ? (p.refunds as Row[]) : []))
    .filter((x) => x.state === "Settled")
    .reduce((n, x) => n + (cents(x.total, true) ?? 0), 0);
  return {
    externalId: id,
    number: text(r.code, 60) ?? id,
    email: normalizeEmail(String(customer.emailAddress ?? "")),
    status: statusOf(state),
    totalCents,
    currency: text(r.currencyCode, 3)?.toUpperCase() ?? "EUR",
    placedAt,
    items,
    stage: state === "Delivered" ? "delivered" : ["Shipped", "PartiallyShipped", "PartiallyDelivered"].includes(state) ? "shipped" : "none",
    refundedCents: back,
    tracking: parcel ? trackingOf(parcel.trackingCode, null, parcel.method) : undefined,
    ...placeOf(address(r.shippingAddress), address(r.billingAddress)),
    ...nameOf(customer.firstName, customer.lastName),
  };
}

const QUERIES = {
  products: `query($options: ProductListOptions) { products(options: $options) { items { id name slug enabled updatedAt featuredAsset { preview } collections { name } variants { sku priceWithTax } } } }`,
  orders: `query($options: OrderListOptions) { orders(options: $options) { items { id code state orderPlacedAt createdAt updatedAt totalWithTax currencyCode customer { emailAddress firstName lastName } shippingAddress { countryCode city } billingAddress { countryCode city }
    fulfillments { state method trackingCode } payments { refunds { total state } }
    lines { quantity linePriceWithTax productVariant { sku name product { id } } } } } }`,
};

export const vendure: ShopConnector = {
  platform: "vendure",
  label: "Vendure",
  normalizeUrl,
  async check(k) {
    const d = await gql<{ activeChannel?: { defaultCurrencyCode?: unknown } }>(k, "query { activeChannel { defaultCurrencyCode } }");
    const c = d.activeChannel?.defaultCurrencyCode;
    return { currency: typeof c === "string" && /^[A-Z]{3}$/.test(c) ? c : "EUR" };
  },
  async list(k, kind, { cursor, offset, limit }) {
    const options = { skip: offset, take: limit, sort: { updatedAt: "ASC" }, ...(cursor ? { filter: { updatedAt: { after: secondBefore(cursor) } } } : {}) };
    const d = await gql<Record<string, { items?: Row[] }>>(k, QUERIES[kind], { options });
    const items = d[kind]?.items;
    if (!Array.isArray(items)) throw new ShopError(NOT_VENDURE);
    return items.map((r) => ({ item: kind === "products" ? productOf(r, k) : orderOf(r), modified: typeof r.updatedAt === "string" ? r.updatedAt : "" }));
  },
};
