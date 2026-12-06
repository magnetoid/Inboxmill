import { createHmac, timingSafeEqual } from "node:crypto";

/** A problem talking to the shop, in words the owner can act on. */
export class ShopError extends Error {}

export const NOT_A_SHOP = "That address did not answer like a WooCommerce shop.";
export type ShopKeys = { url: string; key: string; secret: string };

/** The shop's address as stored: no trailing slash. HTTPS only, except on this machine for development. */
export function normalizeShopUrl(input: string): { ok: true; url: string } | { ok: false; error: string } {
  const bad = { ok: false as const, error: "Enter your shop's address, for example https://shop.example.com." };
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
  if (u.protocol !== "https:" && !local) return { ok: false, error: "The shop's address must start with https://." };
  if (u.username || u.password) return bad;
  return { ok: true, url: `${u.origin}${u.pathname.replace(/\/+$/, "")}` };
}

/** Calls the shop's WooCommerce REST API. Throws ShopError with a plain message. */
export const TOO_SLOW = "The shop took too long to answer. Inboxmill tries again by itself.";

export function wooClient(k: ShopKeys, opts: { timeoutMs?: number } = {}) {
  const auth = `Basic ${Buffer.from(`${k.key}:${k.secret}`).toString("base64")}`;
  async function call<T>(method: "GET" | "POST", path: string, params: Record<string, string | number> = {}, body?: unknown): Promise<T> {
    const u = new URL(`${k.url}/wp-json/wc/v3${path}`);
    for (const [name, v] of Object.entries(params)) u.searchParams.set(name, String(v));
    let res: Response;
    try {
      res = await fetch(u, {
        method,
        headers: { authorization: auth, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(opts.timeoutMs ?? 45_000),
        cache: "no-store",
      });
    } catch (e) {
      if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) throw new ShopError(TOO_SLOW);
      throw new ShopError("Could not reach the shop. Check the address.");
    }
    if (res.status === 401 || res.status === 403) throw new ShopError("The shop refused these keys. Check the consumer key and secret.");
    if (res.status === 404) throw new ShopError(NOT_A_SHOP);
    if (!res.ok) throw new ShopError(`The shop answered with an error (${res.status}).`);
    try {
      return (await res.json()) as T;
    } catch (e) {
      if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) throw new ShopError(TOO_SLOW);
      throw new ShopError(NOT_A_SHOP);
    }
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
