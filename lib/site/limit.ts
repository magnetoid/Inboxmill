const g = globalThis as unknown as { __inboxmillSiteHits?: Map<string, number[]> };
const hits: Map<string, number[]> = (g.__inboxmillSiteHits ??= new Map<string, number[]>());

export const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "content-type", "access-control-max-age": "86400" };
export const MAX_SITE_BODY = 10_000;

/** The caller's address as the reverse proxy reports it. Behind no proxy everyone shares one bucket. */
export const callerIp = (req: Request) => (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim().slice(0, 64) || "unknown";

/** True if this address may make another request of this kind now: at most `max` in any minute. In memory, per process. */
export function allowIp(kind: string, ip: string, max: number, now = Date.now()): boolean {
  if (hits.size > 50_000) hits.clear(); // a flood from many addresses must not grow this without end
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
