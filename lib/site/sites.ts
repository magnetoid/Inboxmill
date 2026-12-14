import { baseUrl, currentWorkspace } from "@/lib/workspace/context";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { sites } from "@/db/schema";
import { m } from "@/lib/i18n/translate";

/** The host (with port, if any) of an address the owner typed, or null if it is not a web address. */
export function hostOf(input: string): string | null {
  const raw = input.trim();
  if (!raw || /\s/.test(raw)) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (!u.hostname.includes(".") && u.hostname !== "localhost") return null;
    return u.host.toLowerCase().slice(0, 255);
  } catch {
    return null;
  }
}

/**
 * Per workspace database: each workspace has its own sites. One for the whole process: Next loads this file apart for pages
 * and for endpoints, and a site added on a page must count at once where visits come in.
 */
const g = globalThis as unknown as { __inboxmillSites?: Map<string, { at: number; hosts: string[] }> };
const cache = (g.__inboxmillSites ??= new Map());
const fresh = () => process.env.NODE_ENV === "test";

/** The owner's sites. Cached for 30 seconds: every recorded event asks. */
export async function listSites(): Promise<string[]> {
  const key = (await currentWorkspace()).database ?? "";
  const hit = cache.get(key);
  if (!fresh() && hit && Date.now() - hit.at < 30_000) return hit.hosts;
  const rows = await db.select({ host: sites.host }).from(sites).orderBy(sites.host);
  const hosts = rows.map((r) => r.host);
  cache.set(key, { at: Date.now(), hosts });
  return hosts;
}

export async function addSite(input: string): Promise<{ ok: true; host: string } | { ok: false; error: string }> {
  const host = hostOf(String(input ?? ""));
  if (!host) return { ok: false, error: m("Enter your shop's address, for example shop.example.com.") };
  if ((await listSites()).length >= 20 && !(await listSites()).includes(host)) return { ok: false, error: m("You can name at most 20 sites.") };
  await db.insert(sites).values({ host }).onConflictDoNothing();
  cache.clear();
  return { ok: true, host };
}

export async function removeSite(host: string): Promise<void> {
  await db.delete(sites).where(eq(sites.host, host));
  cache.clear();
}

/** True if this address is on one of the owner's sites, or is a landing page of theirs here. */
export async function isOwnSite(url: string): Promise<boolean> {
  try {
    const u = new URL(url);
    return (await listSites()).includes(u.host.toLowerCase()) || (u.pathname.startsWith("/p/") && u.origin === new URL(await baseUrl()).origin);
  } catch {
    return false;
  }
}
