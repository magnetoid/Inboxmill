import { AsyncLocalStorage } from "node:async_hooks";
import { and, eq, sql } from "drizzle-orm";
import { controlDb } from "@/db/control";
import { workspaces } from "@/db/schema/workspaces";
import { getEnv } from "@/lib/env";
import { m } from "@/lib/i18n/translate";

/** The workspace a piece of work belongs to. The default workspace has no id: its data is in the control database. */
export type Workspace = {
  id: string | null;
  slug: string | null;
  name: string;
  /** The Postgres database, or null for the control database. */
  database: string | null;
  /** Where its public links point, without a trailing slash. */
  baseUrl: string;
};

export type WorkspaceRow = typeof workspaces.$inferSelect;

/** Asked for a subdomain no workspace has. Never answered with the default workspace's data. */
export class WorkspaceNotFound extends Error {
  constructor(host: string) {
    super(`No workspace at ${host}.`);
    this.name = "WorkspaceNotFound";
  }
}

const g = globalThis as unknown as { __inboxmillWorkspace?: AsyncLocalStorage<Workspace>; __inboxmillWsByHeaders?: WeakMap<object, Promise<Workspace>> };
// Kept on globalThis: Next can load this module more than once, and every copy must see the same store.
const store = (g.__inboxmillWorkspace ??= new AsyncLocalStorage<Workspace>());
const byHeaders = (g.__inboxmillWsByHeaders ??= new WeakMap());

const appUrl = () => new URL(getEnv().APP_URL);

export function defaultWorkspace(): Workspace {
  return { id: null, slug: null, name: m("Main workspace"), database: null, baseUrl: getEnv().APP_URL };
}

/** The base URL of a workspace: its own domain once that works, else its subdomain of APP_URL. */
export function baseUrlOf(row: Pick<WorkspaceRow, "slug" | "customDomain" | "domainStatus">): string {
  const app = appUrl();
  if (row.customDomain && row.domainStatus === "active") return `${app.protocol}//${row.customDomain}`;
  return `${app.protocol}//${row.slug}.${app.host}`;
}

export function toWorkspace(row: WorkspaceRow): Workspace {
  return { id: row.id, slug: row.slug, name: row.name, database: row.database, baseUrl: baseUrlOf(row) };
}

/** Runs `fn` with `ws` as the current workspace: every `db` query inside it goes to that workspace's database. */
export function runInWorkspace<T>(ws: Workspace, fn: () => T): T {
  return store.run(ws, fn);
}

/** Which workspace a request host belongs to. */
export async function workspaceForHost(rawHost: string | null): Promise<Workspace> {
  if (!rawHost) return defaultWorkspace();
  const host = rawHost.trim().toLowerCase();
  const app = appUrl().host.toLowerCase();
  if (host === app) return defaultWorkspace();
  if (host.endsWith(`.${app}`)) {
    const slug = host.slice(0, -app.length - 1);
    const [row] = slug.includes(".") ? [] : await controlDb.select().from(workspaces).where(and(eq(workspaces.slug, slug), eq(workspaces.status, "ready")));
    if (!row) throw new WorkspaceNotFound(host);
    return toWorkspace(row);
  }
  // A workspace's own domain, once proven, or one it used before. A domain saved but not proven takes nothing over.
  // Hosts that are neither (a health check by IP, say) keep reaching the default workspace, as before workspaces.
  const name = host.replace(/:\d+$/, "");
  const ready = eq(workspaces.status, "ready");
  const [active] = await controlDb.select().from(workspaces).where(and(eq(workspaces.customDomain, name), eq(workspaces.domainStatus, "active"), ready));
  if (active) return toWorkspace(active);
  const [former] = await controlDb.select().from(workspaces).where(and(sql`${name} = any(${workspaces.formerDomains})`, ready));
  return former ? toWorkspace(former) : defaultWorkspace();
}

async function requestHeaders(): Promise<Headers | null> {
  try {
    const { headers } = await import("next/headers");
    return await headers();
  } catch (e) {
    // Outside a request (the worker, a script, a test). Anything else Next throws here is its own business.
    if (e instanceof Error && /outside a request scope|was called outside/i.test(e.message)) return null;
    throw e;
  }
}

/**
 * The current workspace: the one set with runInWorkspace, else the one the request's host names, else the default.
 * Looked up once per request.
 */
export async function currentWorkspace(): Promise<Workspace> {
  const set = store.getStore();
  if (set) return set;
  const h = await requestHeaders();
  if (!h) return defaultWorkspace();
  let found = byHeaders.get(h);
  if (!found) {
    found = workspaceForHost(h.get("host"));
    byHeaders.set(h, found);
  }
  return found;
}

/** Builds an outside address in the current workspace. */
export async function publicUrl(path: string): Promise<string> {
  return `${(await currentWorkspace()).baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
}

/** The current workspace's base URL, for code that builds many links at once. */
export async function baseUrl(): Promise<string> {
  return (await currentWorkspace()).baseUrl;
}

/** The address a request was sent to, as the sender saw it (behind a proxy, req.url may name an inner host). */
export function receivedUrl(req: Request): string {
  const u = new URL(req.url);
  const host = req.headers.get("host") ?? u.host;
  return `${new URL(getEnv().APP_URL).protocol}//${host}${u.pathname}${u.search}`;
}
