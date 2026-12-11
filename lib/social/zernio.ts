// Talks to Zernio (API v2, docs.zernio.com), the service that reaches the social networks.
import { callJson, ServiceError } from "@/lib/connectors/http";
import { getConnection, noteError, secretOf, type Connection } from "@/lib/connectors/store";
import { zernioBase, zernioWords } from "@/lib/connectors/zernio";
import { m } from "@/lib/i18n/translate";

export const NOT_CONNECTED = m("Connect Zernio in Settings first.");

type Call = { method?: string; query?: Record<string, string | number | undefined>; json?: unknown; idempotencyKey?: string; timeoutMs?: number };

export async function zernioConnection(): Promise<Connection | null> {
  const c = await getConnection("social");
  return c?.connector === "zernio" ? c : null;
}

/** One call to Zernio. Throws ServiceError with words for the owner; `status` and `body` stay on it. */
export async function zernioCall<T>(path: string, o: Call = {}): Promise<T> {
  const c = await zernioConnection();
  if (!c) throw new ServiceError(NOT_CONNECTED, 401);
  try {
    const { data } = await callJson<T>(`${zernioBase()}${path}`, {
      service: "Zernio",
      method: o.method,
      query: o.query,
      json: o.json,
      timeoutMs: o.timeoutMs,
      headers: { authorization: `Bearer ${secretOf(c)}`, ...(o.idempotencyKey ? { "idempotency-key": o.idempotencyKey } : {}) },
    });
    if (c.lastError) await noteError(c.id, null);
    return data;
  } catch (e) {
    if (!(e instanceof ServiceError)) throw e;
    const words = zernioWords(e);
    if (e.status === 401 && errorCode(e) !== "account_disconnected") await noteError(c.id, words);
    throw new ServiceError(words, e.status, e.body, e.retryAfter);
  }
}

export const errorCode = (e: ServiceError): string | null => {
  const code = (e.body as { error?: { code?: unknown } } | null)?.error?.code;
  return typeof code === "string" ? code : null;
};

type Page<T> = { data: T[]; pagination?: { nextCursor?: string | null } };
/** Every row of a list, page by page. */
export async function zernioAll<T>(path: string, query: Record<string, string | undefined> = {}, maxPages = 20): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < maxPages; i++) {
    const p = await zernioCall<Page<T>>(path, { query: { ...query, limit: 100, cursor } });
    out.push(...(p.data ?? []));
    cursor = p.pagination?.nextCursor ?? undefined;
    if (!cursor) break;
  }
  return out;
}

export type ZProfile = { id: string; name: string; isDefault: boolean };
export type ZAccount = { id: string; platform: string; profileId: string; username: string; displayName: string | null; profilePicture: string | null; profileUrl: string | null; status: string; parentAccountId: string | null };
export type ZConnection = { id: string; platform: string; status: "awaiting_authorization" | "awaiting_selection" | "connected" | "failed" | "expired"; options: { id: string; name: string; kind: string; detail: string | null }[] | null; error: { code: string; message: string } | null; authUrl?: string };
export type ZPost = { id: string; status: string; platforms: { accountId: string; status: string; platformPostUrl: string | null; publishedAt: string | null; error: { message: string; category: string | null } | null }[] };
