// Shopify through the Admin GraphQL API. The owner makes an app for their own store in Shopify's Dev Dashboard
// and pastes its client ID and secret: Inboxmill asks for a token with them (it lasts a day), and Shopify signs
// webhooks with the same secret.
import { createHmac, timingSafeEqual } from "node:crypto";
import { normalizeEmail } from "@/lib/contacts/service";
import type { OrderItem } from "@/db/schema";
import { categoriesOf, cents, idOf, left, nameOf, placeOf, quantity, secondBefore, CodeTaken, ShopError, shopFetch, text, TOO_SLOW, trackingOf, webAddress, webUrl, when, type ShopConnector, type ShopKeys, type ShopOrder, type OrderStage, type ShopProduct } from "./types";
import { m } from "@/lib/i18n/translate";

const VERSION = () => process.env.SHOPIFY_API_VERSION || "2026-10";
const REFUSED = m("Shopify refused this client ID and secret. Check them in the app's settings in the Dev Dashboard.");
const NOT_SHOPIFY = m("That address did not answer like a Shopify shop. Use the address that ends in .myshopify.com.");
const NO_ACCESS = m("The Shopify app may not read this. Give it the read_products and read_orders access scopes (and read_all_orders for orders older than 60 days), then release a new version.");
const TOPICS = ["ORDERS_CREATE", "ORDERS_UPDATED", "ORDERS_DELETE", "PRODUCTS_CREATE", "PRODUCTS_UPDATE", "PRODUCTS_DELETE"] as const;

function normalizeUrl(input: string): { ok: true; url: string } | { ok: false; error: string } {
  const raw = String(input ?? "").trim();
  const a = webAddress(/^[a-z0-9][a-z0-9-]*$/i.test(raw) ? `${raw}.myshopify.com` : raw, "your-shop.myshopify.com");
  if (!a.ok) return a;
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(a.url.hostname);
  if (!local && !a.url.hostname.endsWith(".myshopify.com")) return { ok: false, error: m("Use your shop's address that ends in .myshopify.com. You find it in Shopify under Settings → Domains.") };
  return { ok: true, url: a.url.origin };
}

const tg = globalThis as unknown as { __inboxmillShopifyTokens?: Map<string, { token: string; until: number }> };
const tokens = (tg.__inboxmillShopifyTokens ??= new Map());

async function token(k: ShopKeys, fresh = false): Promise<string> {
  const id = `${k.url}|${k.key}|${createHmac("sha256", "inboxmill-token-cache").update(k.secret).digest("base64url")}`;
  const have = tokens.get(id);
  if (have && !fresh && have.until > Date.now()) return have.token;
  let res: Response;
  try {
    res = await fetch(`${k.url}/admin/oauth/access_token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: k.key, client_secret: k.secret }),
      signal: AbortSignal.timeout(30_000),
      cache: "no-store",
    });
  } catch (e) {
    if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) throw new ShopError(TOO_SLOW);
    throw new ShopError(m("Could not reach the shop. Check the address."));
  }
  if (res.status === 404) throw new ShopError(NOT_SHOPIFY);
  if (res.status >= 400 && res.status < 500) throw new ShopError(REFUSED);
  if (!res.ok) throw new ShopError(`The shop answered with an error (${res.status}).`);
  const body = (await res.json().catch(() => null)) as { access_token?: unknown; expires_in?: unknown } | null;
  if (!body || typeof body.access_token !== "string") throw new ShopError(NOT_SHOPIFY);
  const life = typeof body.expires_in === "number" ? body.expires_in : 86_399;
  tokens.set(id, { token: body.access_token, until: Date.now() + Math.max(60, life - 300) * 1000 });
  return body.access_token;
}

type GqlError = { message?: string; extensions?: { code?: string } };
async function gql<T>(k: ShopKeys, query: string, variables: Record<string, unknown> = {}, retried = false): Promise<T> {
  const t = await token(k, retried);
  let body: { data?: T; errors?: GqlError[] | string };
  try {
    body = (await shopFetch(
      `${k.url}/admin/api/${VERSION()}/graphql.json`,
      { method: "POST", headers: { "content-type": "application/json", accept: "application/json", "x-shopify-access-token": t }, body: JSON.stringify({ query, variables }) },
      { refused: "REFUSED", notShop: NOT_SHOPIFY },
    )) as typeof body;
  } catch (e) {
    // The token ran out early: ask for a new one, once.
    if (e instanceof ShopError && e.message === "REFUSED") {
      if (!retried) return gql<T>(k, query, variables, true);
      throw new ShopError(REFUSED);
    }
    throw e;
  }
  const errors = Array.isArray(body?.errors) ? body.errors : body?.errors ? [{ message: String(body.errors) }] : [];
  if (errors.length) {
    if (errors.some((x) => x.extensions?.code === "ACCESS_DENIED")) throw new ShopError(NO_ACCESS);
    if (errors.some((x) => x.extensions?.code === "THROTTLED")) throw new ShopError(m("Shopify asked Inboxmill to slow down. It tries again by itself."));
    throw new ShopError(`Shopify answered with an error: ${String(errors[0].message ?? "unknown").slice(0, 200)}`);
  }
  if (!body?.data) throw new ShopError(NOT_SHOPIFY);
  return body.data;
}

/** Shopify's payment words, in WooCommerce's: paid orders count, the rest do not. */
function statusOf(financial: unknown, cancelledAt: unknown): string {
  if (cancelledAt) return "cancelled";
  const f = String(financial ?? "").toLowerCase();
  return ({ paid: "processing", partially_refunded: "processing", refunded: "refunded", voided: "cancelled", pending: "pending", authorized: "on-hold", partially_paid: "on-hold", expired: "failed" } as Record<string, string>)[f] ?? "pending";
}
const productStatus = (s: unknown) => ({ active: "publish", draft: "draft", archived: "archived", unlisted: "private" })[String(s ?? "").toLowerCase()] ?? "draft";
const page = (k: ShopKeys, handle: unknown) => (typeof handle === "string" && handle ? `${(k.storefront || k.url).replace(/\/+$/, "")}/products/${encodeURIComponent(handle)}` : null);

type GNode = Record<string, unknown>;
/** A webhook's variant can be bought when its stock is not counted, when it may be sold on backorder, or when some are left. */
const variantLeft = (v: GNode) => !v.inventory_management || v.inventory_policy === "continue" || Number(v.inventory_quantity) > 0;
const money = (v: unknown) => (v as { shopMoney?: { amount?: unknown; currencyCode?: unknown } } | null)?.shopMoney;

function productFromGraph(n: GNode, k: ShopKeys): ShopProduct | null {
  const id = idOf(n.id);
  if (!id) return null;
  const v = ((n.variants as { nodes?: GNode[] } | null)?.nodes ?? [])[0];
  const image = (n.featuredMedia as { preview?: { image?: { url?: unknown } } } | null)?.preview?.image?.url;
  return { externalId: id, name: text(n.title, 300) ?? `Product ${id}`, sku: text(v?.sku, 200), priceCents: cents(v?.price), url: webUrl(n.onlineStoreUrl) ?? page(k, n.handle), image: webUrl(image), status: productStatus(n.status), categories: categoriesOf((n.collections as { nodes?: unknown } | null)?.nodes, (c) => c.title), ...(typeof n.hasOutOfStockVariants === "boolean" ? { inStock: n.tracksInventory === false || !n.hasOutOfStockVariants || Number(n.totalInventory) > 0 || v?.inventoryPolicy === "CONTINUE" } : {}), ...(typeof n.tracksInventory === "boolean" ? { stock: n.tracksInventory && v?.inventoryPolicy !== "CONTINUE" ? left(n.totalInventory) : null } : {}) };
}
const GONE = new Set(["CANCELED", "CANCELLED", "LABEL_VOIDED", "FAILURE"]);
/** Delivered means every parcel is, and nothing is left to send. */
function stageOf(whole: unknown, parcels: unknown[]): OrderStage {
  const w = String(whole ?? "").toUpperCase();
  const there = parcels.map((p) => String(p ?? "").toUpperCase()).filter((p) => !GONE.has(p));
  if (w === "FULFILLED" && there.length && there.every((p) => p === "DELIVERED" || p === "PICKED_UP")) return "delivered";
  return ["FULFILLED", "PARTIALLY_FULFILLED", "PARTIAL"].includes(w) ? "shipped" : "none";
}
function orderFromGraph(n: GNode): ShopOrder | null {
  const id = idOf(n.id);
  const placedAt = when(n.createdAt);
  const total = money(n.totalPriceSet);
  const totalCents = cents(total?.amount);
  if (!id || !placedAt || totalCents === null) return null;
  const items: OrderItem[] = ((n.lineItems as { nodes?: GNode[] } | null)?.nodes ?? []).slice(0, MAX_LINES).map((i) => ({
    productId: idOf((i.product as { id?: unknown } | null)?.id) ?? "",
    name: text(i.name, 300) ?? "",
    sku: text(i.sku, 200) ?? undefined,
    quantity: quantity(i.quantity),
    totalCents: cents(money(i.originalTotalSet)?.amount) ?? 0,
  }));
  const parcels = Array.isArray(n.fulfillments) ? (n.fulfillments as GNode[]) : [];
  const parcel = parcels.flatMap((p) => (Array.isArray(p.trackingInfo) ? (p.trackingInfo as GNode[]) : []))[0];
  const to = (n.shippingAddress ?? {}) as GNode;
  // The buyer's name is left out: it would need another access scope, and a missing one fails the whole question.
  return { ...placeOf({ country: to.countryCodeV2, city: to.city }), externalId: id, number: text(n.name, 60) ?? id, email: normalizeEmail(String(n.email ?? "")), status: statusOf(n.displayFinancialStatus, n.cancelledAt), totalCents, currency: text(total?.currencyCode, 3)?.toUpperCase() ?? "USD", placedAt, items, stage: stageOf(n.displayFulfillmentStatus, parcels.map((p) => p.displayStatus)), refundedCents: cents(money(n.totalRefundedSet)?.amount) ?? 0, tracking: trackingOf(parcel?.number, parcel?.url, parcel?.company) };
}

/** Webhooks carry the REST shape of an order or a product. */
const restId = (r: Record<string, unknown>) => idOf(r.admin_graphql_api_id) ?? idOf(r.id);
function productFromRest(r: Record<string, unknown>, k: ShopKeys): ShopProduct | null {
  const id = restId(r);
  if (!id) return null;
  const variants = Array.isArray(r.variants) ? (r.variants as GNode[]) : [];
  const v = variants[0];
  const image = (r.image as { src?: unknown } | null)?.src ?? (Array.isArray(r.images) ? (r.images as { src?: unknown }[])[0]?.src : undefined);
  return { externalId: id, name: text(r.title, 300) ?? `Product ${id}`, sku: text(v?.sku, 200), priceCents: cents(v?.price), url: page(k, r.handle), image: webUrl(image), status: productStatus(r.status), ...(variants.length && variants.every((x) => "inventory_quantity" in x) ? { inStock: variants.some(variantLeft), stock: variants.every((x) => x.inventory_management && x.inventory_policy !== "continue") ? left(variants.reduce((n, x) => n + Math.max(0, Number(x.inventory_quantity) || 0), 0)) : null } : {}) };
}
function orderFromRest(r: Record<string, unknown>): ShopOrder | null {
  const id = restId(r);
  const placedAt = when(r.created_at);
  const totalCents = cents(r.total_price);
  if (!id || !placedAt || totalCents === null) return null;
  const items: OrderItem[] = (Array.isArray(r.line_items) ? (r.line_items as GNode[]) : []).slice(0, 200).map((i) => ({
    productId: idOf(i.product_id) ?? "",
    name: text(i.title ?? i.name, 300) ?? "",
    sku: text(i.sku, 200) ?? undefined,
    quantity: quantity(i.quantity),
    totalCents: Math.round((cents(i.price) ?? 0) * quantity(i.quantity)),
  }));
  const parcels = Array.isArray(r.fulfillments) ? (r.fulfillments as GNode[]) : [];
  const parcel = parcels.find((p) => p.tracking_number || p.tracking_url);
  const customer = (r.customer ?? {}) as GNode;
  const place = (a: unknown) => ({ country: (a as GNode | null)?.country_code, city: (a as GNode | null)?.city });
  const back = (Array.isArray(r.refunds) ? (r.refunds as GNode[]) : [])
    .flatMap((x) => (Array.isArray(x.transactions) ? (x.transactions as GNode[]) : []))
    .filter((x) => x.kind === "refund" && x.status === "success")
    .reduce((sum, x) => sum + (cents(x.amount) ?? 0), 0);
  return { ...placeOf(place(r.shipping_address), place(r.billing_address)), externalId: id, number: text(r.name, 60) ?? id, email: normalizeEmail(String(r.email ?? r.contact_email ?? "")), status: statusOf(r.financial_status, r.cancelled_at), totalCents, currency: text(r.currency, 3)?.toUpperCase() ?? "USD", placedAt, items, stage: stageOf(r.fulfillment_status, parcels.map((p) => (p.status === "cancelled" ? "CANCELED" : p.shipment_status))), refundedCents: back, tracking: parcel ? trackingOf(parcel.tracking_number, parcel.tracking_url, parcel.tracking_company) : undefined, ...nameOf(customer.first_name, customer.last_name) };
}

const LINE = "name sku quantity product { id } originalTotalSet { shopMoney { amount } }";
/** At most this many line items are kept for an order, as for every shop. */
const MAX_LINES = 200;
const MORE_LINES = `query($id: ID!, $after: String) { order(id: $id) { lineItems(first: 100, after: $after) { nodes { ${LINE} } pageInfo { hasNextPage endCursor } } } }`;
type Lines = { nodes?: GNode[]; pageInfo?: { hasNextPage?: boolean; endCursor?: string | null } };

/**
 * An orders page carries the first 25 line items of each order, to stay under Shopify's query cost limit.
 * A bigger order gets the rest here, page by page, so its list of items is whole before it is saved.
 */
async function withAllLines(k: ShopKeys, n: GNode): Promise<GNode> {
  const first = (n.lineItems ?? {}) as Lines;
  const all = [...(first.nodes ?? [])];
  let more = first.pageInfo;
  while (more?.hasNextPage && more.endCursor && all.length < MAX_LINES) {
    const r = await gql<{ order?: { lineItems?: Lines } | null }>(k, MORE_LINES, { id: n.id, after: more.endCursor });
    const page = r.order?.lineItems;
    if (!page?.nodes?.length) break;
    all.push(...page.nodes);
    more = page.pageInfo;
  }
  return { ...n, lineItems: { nodes: all } };
}

const QUERIES = {
  products: `query($first: Int!, $after: String, $query: String) { products(first: $first, after: $after, sortKey: UPDATED_AT, query: $query) {
    nodes { id title handle status onlineStoreUrl updatedAt collections(first: 10) { nodes { title } } tracksInventory totalInventory hasOutOfStockVariants featuredMedia { preview { image { url } } } variants(first: 1) { nodes { price sku inventoryPolicy } } }
    pageInfo { hasNextPage endCursor } } }`,
  orders: `query($first: Int!, $after: String, $query: String) { orders(first: $first, after: $after, sortKey: UPDATED_AT, query: $query) {
    nodes { id name email createdAt updatedAt displayFinancialStatus cancelledAt totalPriceSet { shopMoney { amount currencyCode } }
      displayFulfillmentStatus totalRefundedSet { shopMoney { amount } } shippingAddress { countryCodeV2 city } fulfillments(first: 5) { displayStatus trackingInfo(first: 1) { number url company } }
      lineItems(first: 25) { nodes { ${LINE} } pageInfo { hasNextPage endCursor } } }
    pageInfo { hasNextPage endCursor } } }`,
};
/** Shops whose app may not read buyers' addresses: their orders are copied without. Asked again after a restart. */
const ag = globalThis as unknown as { __inboxmillShopifyNoPlace?: Set<string> };
const noPlace = (ag.__inboxmillShopifyNoPlace ??= new Set());
async function listPage(k: ShopKeys, kind: "products" | "orders", variables: Record<string, unknown>): Promise<Page | undefined> {
  const without = () => gql<Record<string, Page>>(k, QUERIES[kind].replace("shippingAddress { countryCodeV2 city } ", ""), variables);
  if (kind === "orders" && noPlace.has(k.url)) return (await without())[kind];
  try {
    return (await gql<Record<string, Page>>(k, QUERIES[kind], variables))[kind];
  } catch (e) {
    if (kind !== "orders" || !(e instanceof ShopError) || e.message !== NO_ACCESS) throw e;
    const page = (await without())[kind];
    noPlace.add(k.url);
    return page;
  }
}
type Page = { nodes: GNode[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };

export const shopify: ShopConnector = {
  platform: "shopify",
  label: "Shopify",
  // A query may cost at most 1000 points, and a connection costs its size times its nodes: 10 orders of 25 lines, or 50 products.
  pageSize: { products: 50, orders: 10 },
  normalizeUrl,
  async check(k) {
    // Asking for a new token is what proves the secret is right.
    await token(k, true);
    const d = await gql<{ shop?: { currencyCode?: unknown } }>(k, "query { shop { currencyCode } }");
    const c = d.shop?.currencyCode;
    return { currency: typeof c === "string" && /^[A-Z]{3}$/.test(c) ? c : "USD" };
  },
  async list(k, kind, { cursor, offset, limit }) {
    const query = cursor ? `updated_at:>='${secondBefore(cursor)}'` : null;
    // Shopify pages with cursors, not numbers: walk to the page asked for. Only many changes in one second need this.
    let after: string | null = null;
    for (let skipped = 0; skipped < offset; skipped += limit) {
      const skip: Page | undefined = await listPage(k, kind, { first: limit, after, query });
      if (!skip?.pageInfo.hasNextPage) return [];
      after = skip.pageInfo.endCursor;
    }
    const p: Page | undefined = await listPage(k, kind, { first: limit, after, query });
    if (!p || !Array.isArray(p.nodes)) throw new ShopError(NOT_SHOPIFY);
    // One order after another: Shopify limits how fast an app may ask.
    const nodes: GNode[] = [];
    for (const n of p.nodes) nodes.push(kind === "orders" ? await withAllLines(k, n) : n);
    return nodes.map((n) => ({ item: kind === "products" ? productFromGraph(n, k) : orderFromGraph(n), modified: typeof n.updatedAt === "string" ? n.updatedAt : "" }));
  },
  async createCoupon(k, c) {
    const value = c.type === "percent" ? { percentage: c.amount / 100 } : { discountAmount: { amount: c.amount.toFixed(2), appliesOnEachItem: false } };
    let r: { discountCodeBasicCreate?: { userErrors?: { message?: string; code?: string }[] } };
    try {
      r = await gql(k, `mutation($basicCodeDiscount: DiscountCodeBasicInput!) { discountCodeBasicCreate(basicCodeDiscount: $basicCodeDiscount) { codeDiscountNode { id } userErrors { field message code } } }`, {
        basicCodeDiscount: {
          title: c.title,
          code: c.code,
          startsAt: new Date().toISOString(),
          endsAt: c.expiresAt ? c.expiresAt.toISOString() : null,
          context: { all: "ALL" },
          customerGets: { value, items: { all: true } },
          appliesOncePerCustomer: true,
          ...(c.once ? { usageLimit: 1 } : {}),
        },
      });
    } catch (e) {
      if (e instanceof ShopError && e.message === NO_ACCESS) throw new ShopError(m("Shopify refused to make the discount code. Give the app the write_discounts access scope, release a new version, and try again."));
      throw e;
    }
    const err = r.discountCodeBasicCreate?.userErrors?.[0];
    if (err?.code === "TAKEN") throw new CodeTaken("Shopify has this discount code already.");
    if (err) throw new ShopError(`Shopify did not make the discount code: ${String(err.message ?? "unknown").slice(0, 200)}`);
  },
  webhooks: {
    async register(k, url) {
      try {
        for (const topic of TOPICS) {
          const d = await gql<{ webhookSubscriptionCreate?: { userErrors?: { message?: string }[] } }>(
            k,
            `mutation($topic: WebhookSubscriptionTopic!, $webhookSubscription: WebhookSubscriptionInput!) {
              webhookSubscriptionCreate(topic: $topic, webhookSubscription: $webhookSubscription) { webhookSubscription { id } userErrors { field message } } }`,
            { topic, webhookSubscription: { uri: url } },
          );
          const errors = d.webhookSubscriptionCreate?.userErrors ?? [];
          if (errors.some((e) => !/already been taken/i.test(String(e.message)))) return false;
        }
        return true;
      } catch {
        return false;
      }
    },
    secret: (k) => k.secret,
    verify(raw, headers, secret) {
      const sig = headers.get("x-shopify-hmac-sha256");
      if (!sig) return false;
      const want = Buffer.from(createHmac("sha256", secret).update(raw).digest("base64"));
      const given = Buffer.from(sig.trim());
      return given.length === want.length && timingSafeEqual(given, want);
    },
    parse(headers, body, k) {
      // Every store the app is installed on signs with the same secret: believe only the connected one.
      if (headers.get("x-shopify-shop-domain") !== new URL(k.url).hostname) return null;
      const topic = headers.get("x-shopify-topic") ?? "";
      const kind = topic.startsWith("orders/") ? "order" : topic.startsWith("products/") ? "product" : null;
      if (!kind || !body || typeof body !== "object") return null;
      const r = body as Record<string, unknown>;
      if (topic.endsWith("/delete")) {
        const id = restId(r);
        return id ? { kind, remove: id } : null;
      }
      if (kind === "order") {
        const item = orderFromRest(r);
        return item ? { kind, item } : null;
      }
      const item = productFromRest(r, k);
      return item ? { kind, item } : null;
    },
  },
};
