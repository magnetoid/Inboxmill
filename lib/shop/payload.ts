// A website made with Payload CMS and its ecommerce plugin, through Payload's REST API with the API key of an admin.
// Amounts are in the currency's smallest unit. Changes arrive with the regular copy.
import { normalizeEmail } from "@/lib/contacts/service";
import type { OrderItem } from "@/db/schema";
import { categoriesOf, cents, idOf, left, nameOf, placeOf, productPage, quantity, secondBefore, ShopError, shopFetch, text, webAddress, when, type ShopConnector, type ShopKeys, type ShopOrder, type ShopProduct } from "./types";
import { m } from "@/lib/i18n/translate";

const UNKNOWN_KEY = m("Payload does not know this API key. Check the key, and the collection it belongs to.");
const NOT_ADMIN = m("This key belongs to someone who may not read all orders. Use the key of an admin.");
const NOT_PAYLOAD = m("That address did not answer like a Payload website, or the API key belongs to another collection. Use the address where Payload's admin panel is, without /admin.");
const NO_SHOP = m("This Payload website has no orders or products. Inboxmill reads those of Payload's ecommerce plugin.");
const BAD_COLLECTION = m("Enter the collection's slug, for example users.");

type Row = Record<string, unknown>;
const row = (v: unknown): Row | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : null);
const rows = (v: unknown): Row[] => (Array.isArray(v) ? v.map(row).filter((x): x is Row => !!x) : []);

function normalizeUrl(input: string): { ok: true; url: string } | { ok: false; error: string } {
  const a = webAddress(input, "https://shop.example.com");
  if (!a.ok) return a;
  return { ok: true, url: `${a.url.origin}${a.url.pathname.replace(/\/+$/, "").replace(/\/(admin|api)$/, "")}` };
}

async function get(k: ShopKeys, path: string, params: Record<string, string | number> = {}, words: { refused?: string; notShop?: string } = {}, timeoutMs?: number): Promise<Row> {
  const collection = k.key || "users";
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(collection)) throw new ShopError(BAD_COLLECTION);
  const u = new URL(`${k.url}/api/${path.replace("{collection}", collection)}`);
  for (const [n, v] of Object.entries(params)) u.searchParams.set(n, String(v));
  const body = row(await shopFetch(u, { headers: { authorization: `${collection} API-Key ${k.secret}`, accept: "application/json" }, timeoutMs }, { refused: words.refused ?? NOT_ADMIN, notShop: words.notShop ?? NOT_PAYLOAD }));
  if (!body) throw new ShopError(NOT_PAYLOAD);
  return body;
}
async function find(k: ShopKeys, collection: string, params: Record<string, string | number>, timeoutMs?: number): Promise<Row[]> {
  const d = await get(k, collection, params, { notShop: NO_SHOP }, timeoutMs);
  if (!Array.isArray(d.docs)) throw new ShopError(NOT_PAYLOAD);
  return rows(d.docs);
}

const CODE = /^[A-Z]{3}$/;
const codeOf = (v: unknown) => (typeof v === "string" && CODE.test(v.toUpperCase()) ? v.toUpperCase() : null);
/** Inboxmill counts in hundredths, Payload in the currency's own smallest unit: 900 yen are 900. */
function amount(v: unknown, currency: string): number | null {
  let digits = 2;
  try {
    digits = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {}
  return typeof v === "number" ? cents(v * 10 ** (2 - digits), true) : null;
}
/** What a product or variant costs: "priceInEUR", unless "priceInEUREnabled" says it has no price of its own. */
function priceOf(r: Row, currency: string): number | null {
  const of = (name: string) => r[Object.keys(r).find((x) => x.toLowerCase() === name.toLowerCase()) ?? ""];
  return of(`priceIn${currency}Enabled`) === false ? null : amount(of(`priceIn${currency}`), currency);
}

/** The currency of the latest order, or of the first price there is. Payload does not tell which one is the main one. */
async function shopCurrency(k: ShopKeys): Promise<string> {
  const [order] = await find(k, "orders", { limit: 1, depth: 0, sort: "-createdAt" });
  const ordered = codeOf(order?.currency);
  if (ordered) return ordered;
  for (const p of await find(k, "products", { limit: 20, depth: 1 }))
    for (const r of [p, ...rows(row(p.variants)?.docs)])
      for (const name of Object.keys(r)) {
        const code = codeOf(/^priceIn([A-Za-z]{3})$/.exec(name)?.[1]);
        if (code && priceOf(r, code) !== null) return code;
      }
  return "USD";
}
const tg = globalThis as unknown as { __inboxmillPayloadCurrency?: Map<string, string> };
const currencies = (tg.__inboxmillPayloadCurrency ??= new Map());

/** Uploads have an address on the website itself, unless they live elsewhere. */
function picture(k: ShopKeys, upload: unknown): string | null {
  const url = row(upload)?.url;
  if (typeof url !== "string" || !url) return null;
  try {
    const u = new URL(url, k.url);
    return /^https?:$/.test(u.protocol) ? u.href.slice(0, 2000) : null;
  } catch {
    return null;
  }
}

/** Payload puts only the first ten variants in a product. The others are asked for, so the last size in stock counts too. */
async function withVariants(k: ShopKeys, r: Row, timeoutMs?: number): Promise<Row> {
  if (!r.enableVariants || !row(r.variants)?.hasNextPage) return r;
  const docs: Row[] = [];
  for (let page = 1; page <= 10; page++) {
    const more = await find(k, "variants", { "where[product][equals]": String(r.id), depth: 0, sort: "id", limit: 100, page }, timeoutMs);
    docs.push(...more);
    if (more.length < 100) break;
  }
  return { ...r, variants: { docs } };
}

function productOf(r: Row, k: ShopKeys, currency: string): ShopProduct | null {
  const id = idOf(r.id);
  if (!id) return null;
  const variants = r.enableVariants ? rows(row(r.variants)?.docs).filter((v) => (v._status ?? "published") === "published") : [];
  const stock = (variants.length ? variants : [r]).map((x) => x.inventory).filter((n): n is number => typeof n === "number");
  const price = [r, ...variants].map((x) => priceOf(x, currency)).find((p) => p !== null) ?? null;
  const status = r._status ?? "published";
  return {
    externalId: id,
    name: text(r.title ?? r.name, 300) ?? `Product ${id}`,
    sku: text(r.sku, 200) ?? text(variants[0]?.sku, 200),
    priceCents: price,
    url: productPage(k.storefront ?? k.url, r.slug),
    image: picture(k, rows(r.gallery).find((g) => row(g.image))?.image) ?? picture(k, r.image) ?? picture(k, row(r.meta)?.image),
    status: status === "published" ? "publish" : String(status).slice(0, 40),
    inStock: stock.length ? stock.some((n) => n > 0) : undefined,
    stock: stock.length ? left(stock.reduce((n, x) => n + Math.max(0, x), 0)) : null,
    categories: categoriesOf(r.categories, (c) => c.title ?? c.name),
  };
}

const STATUS = ["processing", "completed", "cancelled", "refunded"];
function orderOf(r: Row): ShopOrder | null {
  const id = idOf(r.id);
  const placedAt = when(r.createdAt);
  const currency = codeOf(r.currency) ?? "USD";
  const totalCents = amount(r.amount, currency);
  if (!id || !placedAt || totalCents === null) return null;
  const all = Array.isArray(r.items) ? r.items : [];
  const lines = rows(all).slice(0, 200).flatMap((i) => {
    const p = row(i.product);
    const v = row(i.variant);
    const product = idOf(p?.id ?? i.product);
    if (!product) return [];
    const n = quantity(i.quantity);
    const each = (v && priceOf(v, currency)) ?? (p && priceOf(p, currency));
    const item: OrderItem = { productId: product, name: text(v?.title ?? p?.title ?? p?.name, 300) ?? `Product ${product}`, quantity: n };
    const sku = text(v?.sku ?? p?.sku, 200);
    if (sku) item.sku = sku;
    return [{ item, now: each === null ? null : each * n }];
  });
  // An order says what was paid, not for what. Today's prices are the ones paid when they add up to it.
  // With a product gone from the shop nothing is certain.
  const known = lines.length === all.length && (lines.length === 1 || lines.reduce((sum, l) => sum + (l.now ?? NaN), 0) === totalCents);
  const to = row(r.shippingAddress) ?? {};
  const status = STATUS.includes(String(r.status)) ? String(r.status) : "pending";
  return {
    externalId: id,
    number: text(r.orderNumber, 60) ?? id,
    email: normalizeEmail(String(r.customerEmail || row(r.customer)?.email || "")),
    status,
    totalCents,
    currency,
    placedAt,
    items: lines.map((l) => (known ? { ...l.item, totalCents: lines.length === 1 ? totalCents : l.now! } : l.item)),
    // Payload knows no parcels: an order is marked completed when it is dealt with.
    stage: status === "completed" ? "shipped" : "none",
    ...placeOf({ country: to.country, city: to.city }),
    ...nameOf(to.firstName, to.lastName),
  };
}

export const payload: ShopConnector = {
  platform: "payload",
  label: "Payload",
  pageSize: { products: 50, orders: 50 },
  normalizeUrl,
  async check(k) {
    // With a key it does not know, Payload treats the caller as nobody instead of refusing.
    const me = await get(k, "{collection}/me", { depth: 0 }, { refused: UNKNOWN_KEY });
    if (!row(me.user)) throw new ShopError(UNKNOWN_KEY);
    const currency = await shopCurrency(k);
    // Customers may read their own orders, so only this tells an admin: nobody else may read transactions.
    try {
      await get(k, "transactions", { limit: 1, depth: 0 }, { notShop: "" });
    } catch (e) {
      if (!(e instanceof ShopError) || e.message) throw e;
    }
    currencies.set(k.url, currency);
    return { currency };
  },
  async list(k, kind, { cursor, offset, limit, timeoutMs }) {
    let currency = currencies.get(k.url);
    if (kind === "products" && !currency) currencies.set(k.url, (currency = await shopCurrency(k)));
    const docs = await find(k, kind, { depth: 1, sort: "updatedAt,id", limit, page: Math.floor(offset / limit) + 1, ...(cursor ? { "where[updatedAt][greater_than]": secondBefore(cursor) } : {}) }, timeoutMs);
    const full = kind === "products" ? await Promise.all(docs.map((r) => withVariants(k, r, timeoutMs))) : docs;
    return full.map((r) => ({ item: kind === "products" ? productOf(r, k, currency ?? "USD") : orderOf(r), modified: typeof r.updatedAt === "string" ? r.updatedAt : "" }));
  },
};
