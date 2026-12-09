/** A problem talking to an outside service, in words the owner can act on. */
export class ServiceError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
    readonly body: unknown = null,
    readonly retryAfter: number | null = null,
  ) {
    super(message);
  }
}

type Options = { method?: string; headers?: Record<string, string>; query?: Record<string, string | number | undefined>; json?: unknown; timeoutMs?: number; service: string };

/** Calls a JSON API. Anything but a 2xx answer throws ServiceError; the caller turns known codes into better words. */
export async function callJson<T>(url: string, o: Options): Promise<{ status: number; data: T }> {
  const u = new URL(url);
  for (const [k, v] of Object.entries(o.query ?? {})) if (v !== undefined) u.searchParams.set(k, String(v));
  let status: number;
  let text: string;
  let retryAfter: number | null = null;
  try {
    const res = await fetch(u, {
      method: o.method ?? "GET",
      headers: { accept: "application/json", ...(o.json !== undefined ? { "content-type": "application/json" } : {}), ...o.headers },
      body: o.json !== undefined ? JSON.stringify(o.json) : undefined,
      signal: AbortSignal.timeout(o.timeoutMs ?? 30_000),
      cache: "no-store",
      // A key must not follow a redirect to another address.
      redirect: "error",
    });
    status = res.status;
    const wait = Number(res.headers.get("retry-after"));
    if (Number.isFinite(wait) && wait > 0) retryAfter = wait;
    text = await res.text();
  } catch (e) {
    if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) throw new ServiceError(`${o.service} took too long to answer.`);
    throw new ServiceError(`Could not reach ${o.service}.`);
  }
  let data: unknown = null;
  let readable = true;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    readable = false;
  }
  if (status < 200 || status >= 300) throw new ServiceError(`${o.service} answered with an error (${status}).`, status, data, retryAfter);
  if (!readable) throw new ServiceError(`${o.service} gave an answer Inboxmill could not read.`, status);
  return { status, data: data as T };
}
