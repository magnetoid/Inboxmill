// What every shop gives Inboxmill, whichever shop software it runs on.
import type { OrderItem } from "@/db/schema";
import { safeFetch, type SafeInit } from "@/lib/net/safe-post";
import { m } from "@/lib/i18n/translate";

export type ShopPlatform = "woocommerce" | "shopify" | "vendure" | "medusa" | "payload";
export const PLATFORMS: ShopPlatform[] = ["woocommerce", "shopify", "vendure", "medusa", "payload"];
export const isPlatform = (v: unknown): v is ShopPlatform => typeof v === "string" && (PLATFORMS as string[]).includes(v);

/** What the owner pasted. `key` is the WooCommerce consumer key, the Shopify client ID, or the collection of a Payload key; the others have none. */
export type ShopKeys = { url: string; key: string; secret: string; storefront?: string };

export type ShopProduct = { externalId: string; name: string; sku: string | null; priceCents: number | null; url: string | null; image: string | null; status: string; /** Left out when the shop does not say. */ inStock?: boolean; /** How many are left over all variants. Null when the shop does not count them; left out when it does not say. */ stock?: number | null; /** Names of the categories or collections it is in. Left out when the shop does not say. */ categories?: string[] };
/**
 * Statuses are WooCommerce's words, whatever the shop: "processing" and "completed" are paid for and count,
 * "pending", "on-hold", "cancelled", "refunded", "failed" do not, and "trash" removes the order.
 */
export type ShopOrder = {
  externalId: string;
  number: string;
  email: string | null;
  status: string;
  totalCents: number;
  currency: string;
  placedAt: Date;
  items: OrderItem[];
  /** How far the goods got. Left out when the shop does not say. */
  stage?: OrderStage;
  /** Money given back so far. */
  refundedCents?: number;
  tracking?: Tracking;
  /** Where it went. Left out when the shop does not say. */
  country?: string;
  city?: string;
  firstName?: string;
  lastName?: string;
};
export type OrderStage = "none" | "shipped" | "delivered";
export type Tracking = { number?: string; url?: string; carrier?: string };
/** Where the parcel is, from what the shop says. Undefined when it says nothing of use. */
export function trackingOf(number: unknown, url: unknown, carrier: unknown): Tracking | undefined {
  const t: Tracking = {};
  const n = text(number, 200);
  const u = webUrl(url);
  const c = text(carrier, 100);
  if (n) t.number = n;
  if (u) t.url = u;
  if (c) t.carrier = c;
  return n || u ? t : undefined;
}
export const nameOf = (first: unknown, last: unknown) => ({ ...(text(first, 200) ? { firstName: text(first, 200)! } : {}), ...(text(last, 200) ? { lastName: text(last, 200)! } : {}) });

/** Country (two letters) and city of the first of these addresses that names a country. */
export function placeOf(...addresses: { country?: unknown; city?: unknown }[]): { country?: string; city?: string } {
  for (const a of addresses) {
    const country = typeof a.country === "string" && /^[a-z]{2}$/i.test(a.country.trim()) ? a.country.trim().toUpperCase() : null;
    const city = text(a.city, 100);
    if (country) return { country, ...(city ? { city } : {}) };
  }
  return {};
}
const ENTITY: Record<string, string> = { "&amp;": "&", "&#038;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#039;": "'", "&#8217;": "’", "&#8211;": "–" };
/** Category names without doubles, as people read them (WordPress writes "Tea &amp; cakes"). Undefined when the shop said nothing. */
export function categoriesOf(list: unknown, name: (x: Record<string, unknown>) => unknown = (x) => x.name): string[] | undefined {
  if (!Array.isArray(list)) return undefined;
  const names = list.map((x) => (x && typeof x === "object" ? text(name(x as Record<string, unknown>), 200) : null)).filter((x): x is string => !!x);
  return [...new Set(names.map((n) => n.replace(/&(amp|lt|gt|quot|#038|#039|#8217|#8211);/g, (e) => ENTITY[e])))].slice(0, 50);
}

export type Kind = "products" | "orders";
/** One row of a page: null when it is not something to keep (an open cart), but its change time still moves the copy on. */
export type Listed = { item: ShopProduct | ShopOrder | null; modified: string };
/** What one webhook call means. */
export type Change = { kind: "product" | "order"; remove: string } | { kind: "product"; item: ShopProduct } | { kind: "order"; item: ShopOrder } | null;

export const PER_PAGE = 100;

export interface ShopConnector {
  platform: ShopPlatform;
  label: string;
  /** Rows per request, when the shop needs fewer than PER_PAGE. */
  pageSize?: Partial<Record<Kind, number>>;
  /** Checks the address as typed and returns it as stored. */
  normalizeUrl(input: string): { ok: true; url: string } | { ok: false; error: string };
  /** Checks the keys. Returns the shop's currency. Throws ShopError. */
  check(k: ShopKeys): Promise<{ currency: string }>;
  /**
   * The rows changed since `cursor` (a change time as this connector writes it, compared as text), oldest first, `limit` at a time
   * from `offset`. Rows changed in the cursor's own second come again: storing twice is harmless.
   */
  list(k: ShopKeys, kind: Kind, from: { cursor: string | null; offset: number; limit: number; timeoutMs?: number }): Promise<Listed[]>;
  webhooks?: {
    /** False if the keys may not do that. */
    register(k: ShopKeys, url: string, secret: string): Promise<boolean>;
    /** Who signs: a secret made by Inboxmill (WooCommerce), or the app's own client secret (Shopify). */
    secret(k: ShopKeys, made: string): string;
    verify(raw: string, headers: Headers, secret: string): boolean;
    parse(headers: Headers, body: unknown, k: ShopKeys): Change;
  };
  /** Makes one discount code in the shop. Throws a ShopError in words the owner can act on. */
  createCoupon?(k: ShopKeys, c: NewCoupon): Promise<void>;
}

/** A discount code: a percentage or a fixed amount off the whole order, once per customer, until `expiresAt` (null: no end). `once`: for one person, so it works a single time. */
export type NewCoupon = { code: string; once?: boolean; type: "percent" | "fixed"; amount: number; expiresAt: Date | null; title: string };

/** A problem talking to the shop, in words the owner can act on. */
export class ShopError extends Error {
  /** The shop's own name for the problem, when it gave one. */
  code?: string;
}
/** The shop has this discount code already. */
export class CodeTaken extends ShopError {}

export const TOO_SLOW = m("The shop took too long to answer. Inboxmill tries again by itself.");
const PRIVATE_SHOP = m("The shop's address leads to a private network. If your shop runs there, set WEBHOOK_ALLOW_PRIVATE=1 for Inboxmill and restart it.");

// Small readers shared by the connectors.
export const cents = (v: unknown, minor = false): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  if (!Number.isFinite(n) || Math.abs(n) >= (minor ? 1e15 : 1e13)) return null;
  return Math.round(minor ? n : n * 100);
};
export const when = (v: unknown): Date | null => {
  if (typeof v !== "string" || !v) return null;
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(v) ? v : `${v}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
};
export const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : typeof v === "number" ? String(v).slice(0, max) : null);
export const webUrl = (v: unknown) => (typeof v === "string" && /^https?:\/\//i.test(v) ? v.slice(0, 2000) : null);
export const quantity = (v: unknown) => Math.max(0, Math.min(100_000, Math.round(Number(v) || 0)));
/** An id as text: numbers, or the last part of a Shopify "gid://shopify/Order/123". */
export const idOf = (v: unknown): string | null => {
  const s = typeof v === "number" && Number.isSafeInteger(v) ? String(v) : typeof v === "string" ? v.trim() : typeof v === "bigint" ? String(v) : "";
  const last = s.startsWith("gid://") ? s.slice(s.lastIndexOf("/") + 1) : s;
  return /^[A-Za-z0-9_-]{1,64}$/.test(last) ? last : null;
};
/** A number in stock, or null when there is none to speak of: not counted, or sold on when it runs out. */
export const left = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(1_000_000, Math.floor(v))) : null);
/** One second before a change time, in the same ISO form. */
export const secondBefore = (iso: string): string => {
  const t = new Date(iso).getTime();
  return Number.isNaN(t) ? iso : new Date(t - 1000).toISOString();
};
/** A product page on the shop's own site, when the owner gave its address. */
export const productPage = (storefront: string | undefined, handle: unknown) => (storefront && typeof handle === "string" && handle ? `${storefront.replace(/\/+$/, "")}/products/${encodeURIComponent(handle)}` : null);

/** HTTPS, or plain HTTP on this machine for development. No trailing slash. */
export function webAddress(input: string, example: string): { ok: true; url: URL } | { ok: false; error: string } {
  const bad = { ok: false as const, error: `Enter your shop's address, for example ${example}.` };
  const raw = String(input ?? "").trim();
  if (!raw || /\s/.test(raw)) return bad;
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return bad;
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  if (!local && !u.hostname.includes(".")) return bad;
  if (u.protocol !== "https:" && !local) return { ok: false, error: m("The shop's address must start with https://.") };
  if (u.username || u.password) return bad;
  return { ok: true, url: u };
}

/** Asks the shop. Any admin of a workspace types its address, so it may not lead inside the server's own network. */
export async function askShop(url: string | URL, init: SafeInit, unreachable: string = m("Could not reach the shop. Check the address.")): Promise<Response> {
  try {
    return await safeFetch(url, init);
  } catch (e) {
    if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) throw new ShopError(TOO_SLOW);
    if ((e as { code?: unknown } | null)?.code === "EPRIVATE") throw new ShopError(PRIVATE_SHOP);
    throw new ShopError(unreachable);
  }
}

/** A JSON call with the shop's own words for what went wrong. */
export async function shopFetch(url: string | URL, init: Omit<SafeInit, "timeoutMs"> & { timeoutMs?: number }, words: { refused: string; notShop: string; unreachable?: string }): Promise<unknown> {
  const res = await askShop(url, { ...init, timeoutMs: init.timeoutMs ?? 45_000 }, words.unreachable);
  if (res.status === 401 || res.status === 403) throw new ShopError(words.refused);
  if (res.status === 404) throw new ShopError(words.notShop);
  if (res.status === 429) throw new ShopError(m("The shop asked Inboxmill to slow down. It tries again by itself."));
  if (!res.ok) {
    const e = new ShopError(`The shop answered with an error (${res.status}).`);
    const said = (await res.json().catch(() => null)) as { code?: unknown } | null;
    if (typeof said?.code === "string") e.code = said.code;
    throw e;
  }
  try {
    return await res.json();
  } catch (e) {
    if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) throw new ShopError(TOO_SLOW);
    throw new ShopError(words.notShop);
  }
}
