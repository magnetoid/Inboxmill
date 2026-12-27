const g = globalThis as unknown as { __inboxmillSiteHits?: Map<string, number[]> };
const hits: Map<string, number[]> = (g.__inboxmillSiteHits ??= new Map<string, number[]>());

export const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "content-type", "access-control-max-age": "86400" };
export const MAX_SITE_BODY = 10_000;

/**
 * The caller's address as the reverse proxy reports it. A proxy adds the address it saw at the END of the header;
 * anything before that was sent by the caller and can be invented. SITE_PROXY_HOPS says how many proxies sit in front (default 1).
 * CLIENT_IP_HEADER names a header to use instead, for a service such as Cloudflare that reports the visitor in one of its own.
 */
export function callerIp(req: { headers: Headers }): string {
  const named = process.env.CLIENT_IP_HEADER?.trim();
  const direct = named ? req.headers.get(named)?.trim() : "";
  if (direct) return direct.slice(0, 64);
  const list = (req.headers.get("x-forwarded-for") ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  const hops = Math.max(1, Number(process.env.SITE_PROXY_HOPS) || 1);
  return (list[list.length - hops] ?? list[0] ?? "").slice(0, 64) || "unknown";
}

/** Limits for everyone together, so inventing addresses or sharing one bucket cannot fill the database. Per minute. */
export const TOTAL_PER_MINUTE = { subscribe: 120, event: 6000, review: 60, reviews: 6000, wishlist: 6000, "hub-code": 60, "hub-check": 120, survey: 1200, picks: 6000, "sign-in": 120, "password-reset": 20 } as const;
export const allowTotal = (kind: keyof typeof TOTAL_PER_MINUTE) => allowIp(`${kind}-total`, "*", TOTAL_PER_MINUTE[kind]);
/** Per-address check first, then the total. A caller refused for their own address does not use up the total. */
export const allowCaller = (kind: keyof typeof TOTAL_PER_MINUTE, req: { headers: Headers }, max: number) => allowIp(kind, callerIp(req), max) && allowTotal(kind);

/**
 * Opens and clicks one address may cause in a minute before only the first of each email counts. Mail services load the pictures of very
 * many people from few addresses, so nothing is refused: see keepEvent in lib/campaigns/events.ts.
 */
export const TRACK_PER_MINUTE = 600;
export const trackingBusy = (req: { headers: Headers }) => !allowIp("track", callerIp(req), TRACK_PER_MINUTE);

/** True if this address may make another request of this kind now: at most `max` in any minute. In memory, per process. */
export function allowIp(kind: string, ip: string, max: number, now = Date.now()): boolean {
  if (hits.size > 50_000) {
    // A flood from many addresses must not grow this without end. Drop only what has run out, never live counts.
    for (const [k, v] of hits) if (!v.length || now - v[v.length - 1] >= 60_000) hits.delete(k);
  }
  const key = `${kind}:${ip}`;
  const recent = (hits.get(key) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= max) {
    hits.set(key, recent);
    return false;
  }
  recent.push(now);
  hits.set(key, recent);
  return true;
}

export function resetSiteLimits() {
  hits.clear();
}

/** Reads a small JSON object from the body, whatever content type the browser used. Null for anything else. */
export async function readSmallJson(req: Request): Promise<Record<string, unknown> | null | "too-large"> {
  if (Number(req.headers.get("content-length") ?? 0) > MAX_SITE_BODY) return "too-large";
  const raw = await req.text();
  if (raw.length > MAX_SITE_BODY) return "too-large";
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}
