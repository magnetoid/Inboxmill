const LIMIT = 120;
const WINDOW_MS = 60_000;
const g = globalThis as unknown as { __inboxmillMcpHits?: Map<string, number[]> };
const hits: Map<string, number[]> = (g.__inboxmillMcpHits ??= new Map<string, number[]>());

/** True if this key may make another request now: at most 120 in any minute. Kept in memory, per app process. */
export function allow(keyId: string, now: number = Date.now()): boolean {
  const recent = (hits.get(keyId) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= LIMIT) {
    hits.set(keyId, recent);
    return false;
  }
  recent.push(now);
  hits.set(keyId, recent);
  return true;
}

export function resetRateLimit() {
  hits.clear();
}
