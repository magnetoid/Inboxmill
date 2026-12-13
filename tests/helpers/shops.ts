// Small stand-ins for Shopify (Admin GraphQL), Vendure (Admin API) and Medusa v2 (Admin REST).
import { createHmac } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

async function listen(handle: (req: IncomingMessage, body: string, res: ServerResponse) => void) {
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => handle(req, body, res));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, stop: () => new Promise<void>((r) => server.close(() => r())) };
}
const json = (res: ServerResponse, status: number, data: unknown) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(data));
};
const byUpdated = <T extends { updatedAt: string }>(rows: T[]) => [...rows].sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));

// ---------------------------------------------------------------- Shopify

export const SHOPIFY_ID = "shopify-client-id";
export const SHOPIFY_SECRET = "shopify-client-secret";

export const shopifyProduct = (id: number, over: Record<string, unknown> = {}) => ({
  id: `gid://shopify/Product/${id}`,
  title: `Tea ${id}`,
  handle: `tea-${id}`,
  status: "ACTIVE",
  onlineStoreUrl: `https://tea.example.com/products/tea-${id}`,
  updatedAt: "2026-11-01T10:00:00Z",
  featuredMedia: { preview: { image: { url: `https://cdn.example.com/tea-${id}.jpg` } } },
  variants: { nodes: [{ price: "12.50", sku: `tea-${id}` }] },
  ...over,
});
export const shopifyOrder = (id: number, email: string, over: Record<string, unknown> = {}) => ({
  id: `gid://shopify/Order/${id}`,
  name: `#${1000 + id}`,
  email,
  createdAt: "2026-11-20T10:00:00Z",
  updatedAt: "2026-11-20T10:00:00Z",
  displayFinancialStatus: "PAID",
  cancelledAt: null,
  totalPriceSet: { shopMoney: { amount: "25.0", currencyCode: "USD" } },
  lineItems: { nodes: [{ name: "Tea 1", sku: "tea-1", quantity: 2, product: { id: "gid://shopify/Product/1" }, originalTotalSet: { shopMoney: { amount: "25.0" } } }] },
  ...over,
});
/** Shopify signs each webhook body with the app's client secret. */
export const shopifySign = (raw: string, secret = SHOPIFY_SECRET) => createHmac("sha256", secret).update(raw).digest("base64");

export async function startFakeShopify(opts: { products?: ReturnType<typeof shopifyProduct>[]; orders?: ReturnType<typeof shopifyOrder>[] } = {}) {
  const state = {
    products: opts.products ?? [],
    orders: opts.orders ?? [],
    webhooks: [] as { topic: string; uri: string }[],
    discounts: [] as Record<string, unknown>[],
    tokens: 0,
    queries: [] as string[],
    denyWebhooks: false,
    /** The app may not read where orders go. */
    denyAddresses: false,
  };
  const TOKEN = "shpat_fake_token";
  const srv = await listen((req, body, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (req.method === "POST" && path === "/admin/oauth/access_token") {
      const f = new URLSearchParams(body);
      if (f.get("grant_type") !== "client_credentials" || f.get("client_id") !== SHOPIFY_ID || f.get("client_secret") !== SHOPIFY_SECRET) return json(res, 400, { error: "invalid_client" });
      state.tokens++;
      return json(res, 200, { access_token: TOKEN, scope: "read_orders,read_products", expires_in: 86399 });
    }
    if (req.method !== "POST" || !/^\/admin\/api\/[\d-]+\/graphql\.json$/.test(path)) return json(res, 404, { errors: "Not Found" });
    if (req.headers["x-shopify-access-token"] !== TOKEN) return json(res, 401, { errors: "[API] Invalid API key or access token" });
    const { query, variables = {} } = JSON.parse(body) as { query: string; variables?: Record<string, unknown> };
    state.queries.push(query);
    if (/\bshop\s*\{\s*currencyCode/.test(query)) return json(res, 200, { data: { shop: { currencyCode: "USD" } } });
    if (/webhookSubscriptionCreate/.test(query)) {
      if (state.denyWebhooks) return json(res, 200, { errors: [{ message: "Access denied", extensions: { code: "ACCESS_DENIED" } }] });
      const sub = variables.webhookSubscription as { uri: string };
      const topic = String(variables.topic);
      if (state.webhooks.some((w) => w.topic === topic && w.uri === sub.uri)) return json(res, 200, { data: { webhookSubscriptionCreate: { webhookSubscription: null, userErrors: [{ field: ["uri"], message: "Address for this topic has already been taken" }] } } });
      state.webhooks.push({ topic, uri: sub.uri });
      return json(res, 200, { data: { webhookSubscriptionCreate: { webhookSubscription: { id: `gid://shopify/WebhookSubscription/${state.webhooks.length}` }, userErrors: [] } } });
    }
    if (/discountCodeBasicCreate/.test(query)) {
      const d = variables.basicCodeDiscount as Record<string, unknown>;
      state.discounts.push(d);
      return json(res, 200, { data: { discountCodeBasicCreate: { codeDiscountNode: { id: `gid://shopify/DiscountCodeNode/${state.discounts.length}` }, userErrors: [] } } });
    }
    if (state.denyAddresses && /shippingAddress/.test(query)) return json(res, 200, { data: null, errors: [{ message: "This app is not approved to use the shippingAddress field.", extensions: { code: "ACCESS_DENIED" } }] });
    // Line items are a connection of their own: an order's items come a page at a time, like Shopify's.
    const linePage = (items: unknown[], first: number, after: unknown) => {
      const from = after ? Number(String(after).replace("l", "")) : 0;
      const nodes = items.slice(from, from + first);
      return { nodes, pageInfo: { hasNextPage: from + first < items.length, endCursor: `l${from + nodes.length}` } };
    };
    const itemsOf = (o: { lineItems: { nodes: unknown[] } }) => o.lineItems.nodes;
    if (/\border\s*\(\s*id:/.test(query)) {
      const o = (state.orders as { id: string; lineItems: { nodes: unknown[] } }[]).find((x) => x.id === variables.id);
      const first = Number(/lineItems\(first:\s*(\d+)/.exec(query)?.[1] ?? 0);
      if (first > 250) return json(res, 200, { errors: [{ message: "first may not be more than 250" }] });
      return json(res, 200, { data: { order: o ? { lineItems: linePage(itemsOf(o), first, variables.after) } : null } });
    }
    const kind = /\borders\s*\(/.test(query) ? "orders" : /\bproducts\s*\(/.test(query) ? "products" : null;
    if (!kind) return json(res, 200, { errors: [{ message: "Unknown query" }] });
    // Shopify refuses a query that would cost more than 1000 points: a connection costs its size times what each node costs.
    const lines = Number(/lineItems\(first:\s*(\d+)/.exec(query)?.[1] ?? 0);
    const cost = Number(variables.first ?? 50) * (kind === "orders" ? lines * 3 + (/fulfillments\(/.test(query) ? 17 : 5) + (/shippingAddress/.test(query) ? 1 : 0) : 7 + Number(/collections\(first:\s*(\d+)/.exec(query)?.[1] ?? 0)) + 2;
    if (cost > 1000) return json(res, 200, { errors: [{ message: `Query cost is ${cost}, which exceeds the single query max cost limit (1000).`, extensions: { code: "MAX_COST_EXCEEDED", cost } }] });
    const since = /updated_at:>='([^']+)'/.exec(String(variables.query ?? ""))?.[1];
    const all = byUpdated(state[kind] as { updatedAt: string }[]).filter((r) => !since || r.updatedAt >= since);
    const first = Number(variables.first ?? 50);
    const start = variables.after ? Number(String(variables.after).replace("c", "")) : 0;
    const lines0 = Number(/lineItems\(first:\s*(\d+)/.exec(query)?.[1] ?? 0);
    const nodes = all.slice(start, start + first).map((n) => (kind === "orders" ? { ...n, lineItems: linePage(itemsOf(n as never), lines0, null) } : n));
    return json(res, 200, { data: { [kind]: { nodes, pageInfo: { hasNextPage: start + first < all.length, endCursor: `c${start + nodes.length}` } } } });
  });
  return { ...srv, state };
}

// ---------------------------------------------------------------- Vendure

export const VENDURE_KEY = "a1b2c3d4e5f6a1b2c3d4e5f6:9f86d081884c7d659a2feaa0c55ad015";

export const vendureProduct = (id: number, over: Record<string, unknown> = {}) => ({
  id: String(id),
  name: `Tea ${id}`,
  slug: `tea-${id}`,
  enabled: true,
  updatedAt: "2026-11-01T10:00:00.000Z",
  featuredAsset: { preview: `https://shop.example.com/assets/tea-${id}.jpg` },
  variants: [{ sku: `tea-${id}`, priceWithTax: 1250 }],
  ...over,
});
export const vendureOrder = (id: number, email: string, over: Record<string, unknown> = {}) => ({
  id: String(id),
  code: `ORD${id}`,
  state: "PaymentSettled",
  orderPlacedAt: "2026-11-20T10:00:00.000Z",
  createdAt: "2026-11-20T09:50:00.000Z",
  updatedAt: "2026-11-20T10:00:00.000Z",
  totalWithTax: 2500,
  currencyCode: "GBP",
  customer: { emailAddress: email },
  lines: [{ quantity: 2, linePriceWithTax: 2500, productVariant: { sku: "tea-1", name: "Tea 1", product: { id: "1" } } }],
  ...over,
});

export async function startFakeVendure(opts: { products?: ReturnType<typeof vendureProduct>[]; orders?: ReturnType<typeof vendureOrder>[] } = {}) {
  const state = { products: opts.products ?? [], orders: opts.orders ?? [], queries: [] as string[] };
  const srv = await listen((req, body, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (req.method !== "POST" || path !== "/admin-api") return json(res, 404, {});
    if (req.headers["vendure-api-key"] !== VENDURE_KEY) return json(res, 200, { errors: [{ message: "You are not currently authorized to perform this action", extensions: { code: "FORBIDDEN" } }], data: null });
    const { query, variables = {} } = JSON.parse(body) as { query: string; variables?: { options?: { filter?: { updatedAt?: { after?: string } }; skip?: number; take?: number } } };
    state.queries.push(query);
    if (/activeChannel/.test(query)) return json(res, 200, { data: { activeChannel: { defaultCurrencyCode: "GBP" } } });
    const kind = /\borders\s*\(/.test(query) ? "orders" : /\bproducts\s*\(/.test(query) ? "products" : null;
    if (!kind) return json(res, 200, { errors: [{ message: "Unknown query" }] });
    const o = variables.options ?? {};
    const after = o.filter?.updatedAt?.after;
    const all = byUpdated(state[kind] as { updatedAt: string }[]).filter((r) => !after || r.updatedAt > after);
    const skip = o.skip ?? 0;
    return json(res, 200, { data: { [kind]: { items: all.slice(skip, skip + (o.take ?? 10)), totalItems: all.length } } });
  });
  return { ...srv, state };
}

// ---------------------------------------------------------------- Medusa

export const MEDUSA_KEY = "sk_fake_medusa_key";

export const medusaProduct = (id: number, over: Record<string, unknown> = {}) => ({
  id: `prod_${id}`,
  title: `Tea ${id}`,
  handle: `tea-${id}`,
  status: "published",
  thumbnail: `https://shop.example.com/tea-${id}.jpg`,
  updated_at: "2026-11-01T10:00:00.000Z",
  variants: [{ sku: `tea-${id}`, prices: [{ currency_code: "eur", amount: 12.5 }] }],
  ...over,
});
export const medusaOrder = (id: number, email: string, over: Record<string, unknown> = {}) => ({
  id: `order_${id}`,
  display_id: 1000 + id,
  email,
  status: "pending",
  payment_status: "captured",
  currency_code: "eur",
  total: 25,
  created_at: "2026-11-20T10:00:00.000Z",
  updated_at: "2026-11-20T10:00:00.000Z",
  items: [{ title: "Tea 1", product_id: "prod_1", variant_sku: "tea-1", quantity: 2, total: 25 }],
  ...over,
});

export async function startFakeMedusa(opts: { products?: ReturnType<typeof medusaProduct>[]; orders?: ReturnType<typeof medusaOrder>[] } = {}) {
  const state = { products: opts.products ?? [], orders: opts.orders ?? [], requests: [] as string[] };
  const srv = await listen((req, _body, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    state.requests.push(`${u.pathname}${u.search}`);
    const auth = req.headers.authorization ?? "";
    const ok = auth === `Basic ${MEDUSA_KEY}` || auth === `Basic ${Buffer.from(`${MEDUSA_KEY}:`).toString("base64")}`;
    if (!ok) return json(res, 401, { type: "unauthorized", message: "Unauthorized" });
    if (u.pathname === "/admin/stores") return json(res, 200, { stores: [{ supported_currencies: [{ currency_code: "usd", is_default: false }, { currency_code: "eur", is_default: true }] }], count: 1, offset: 0, limit: 50 });
    const kind = u.pathname === "/admin/orders" ? "orders" : u.pathname === "/admin/products" ? "products" : null;
    if (!kind) return json(res, 404, { type: "not_found", message: "Not found" });
    const gt = u.searchParams.get("updated_at[$gt]");
    const all = [...(state[kind] as { updated_at: string }[])].sort((a, b) => a.updated_at.localeCompare(b.updated_at)).filter((r) => !gt || r.updated_at > gt);
    const offset = Number(u.searchParams.get("offset") ?? 0);
    const limit = Number(u.searchParams.get("limit") ?? 50);
    return json(res, 200, { [kind]: all.slice(offset, offset + limit), count: all.length, offset, limit });
  });
  return { ...srv, state };
}

// ---------------------------------------------------------------- Payload (CMS) with its ecommerce plugin

export const PAYLOAD_KEY = "fake-payload-key";

export const payloadProduct = (id: number, over: Record<string, unknown> = {}) => ({
  id,
  title: `Tea ${id}`,
  slug: `tea-${id}`,
  _status: "published",
  updatedAt: "2026-11-01T10:00:00.000Z",
  priceInEUREnabled: true,
  priceInEUR: 1250,
  inventory: 5,
  gallery: [{ image: { id: 1, url: `/api/media/file/tea-${id}.jpg` } }],
  ...over,
});
export const payloadOrder = (id: number, email: string | null, over: Record<string, unknown> = {}) => ({
  id,
  status: "processing",
  amount: 2500,
  currency: "EUR",
  customerEmail: email,
  createdAt: "2026-11-20T10:00:00.000Z",
  updatedAt: "2026-11-20T10:00:00.000Z",
  items: [{ id: "a", quantity: 2, product: payloadProduct(1) }],
  ...over,
});

/** Like Payload: a key it does not know is no error, the caller is only nobody and sees what is public. */
export async function startFakePayload(opts: { products?: object[]; orders?: object[]; variants?: object[]; customer?: boolean; plugin?: boolean; collection?: string } = {}) {
  const state = { products: opts.products ?? [], orders: opts.orders ?? [], requests: [] as string[] };
  const users = opts.collection ?? "users";
  const srv = await listen((req, _body, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    state.requests.push(`${u.pathname}${u.search}`);
    const known = req.headers.authorization === `${users} API-Key ${PAYLOAD_KEY}`;
    const refuse = () => json(res, 403, { errors: [{ message: "You are not allowed to perform this action." }] });
    const page = (all: object[]) => {
      const limit = Number(u.searchParams.get("limit") ?? 10);
      const n = Number(u.searchParams.get("page") ?? 1);
      return json(res, 200, { docs: all.slice((n - 1) * limit, n * limit), totalDocs: all.length, limit, page: n, hasNextPage: n * limit < all.length });
    };
    if (u.pathname === `/api/${users}/me`) return json(res, 200, { user: known ? { id: 1, email: "owner@example.com", collection: users } : null, message: "Account" });
    const kind = u.pathname === "/api/orders" ? "orders" : u.pathname === "/api/products" ? "products" : null;
    if (u.pathname === "/api/transactions" && opts.plugin !== false) return known && !opts.customer ? page([]) : refuse();
    if (u.pathname === "/api/variants" && opts.variants) return known ? page(opts.variants.filter((v) => String((v as { product: unknown }).product) === u.searchParams.get("where[product][equals]"))) : refuse();
    if (!kind || opts.plugin === false) return json(res, 404, { message: "Route not found" });
    if (kind === "orders" && !known) return refuse();
    const after = u.searchParams.get("where[updatedAt][greater_than]");
    const sort = u.searchParams.get("sort") ?? "-createdAt";
    const by = sort.split(",")[0];
    const field = by.replace("-", "") as "updatedAt";
    const all = (state[kind] as { updatedAt: string }[]).filter((r) => !after || r.updatedAt > after).sort((a, b) => String(a[field]).localeCompare(String(b[field])) * (by.startsWith("-") ? -1 : 1));
    return page(all);
  });
  return { ...srv, state };
}
