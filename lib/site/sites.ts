import { eq } from "drizzle-orm";
import { db } from "@/db";
import { sites } from "@/db/schema";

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

let cache: { at: number; hosts: string[] } | null = null;
const fresh = () => process.env.NODE_ENV === "test";

/** The owner's sites. Cached for 30 seconds: every recorded event asks. */
export async function listSites(): Promise<string[]> {
  if (!fresh() && cache && Date.now() - cache.at < 30_000) return cache.hosts;
  const rows = await db.select({ host: sites.host }).from(sites).orderBy(sites.host);
  cache = { at: Date.now(), hosts: rows.map((r) => r.host) };
  return cache.hosts;
}

export async function addSite(input: string): Promise<{ ok: true; host: string } | { ok: false; error: string }> {
  const host = hostOf(String(input ?? ""));
  if (!host) return { ok: false, error: "Enter your shop's address, for example shop.example.com." };
  if ((await listSites()).length >= 20 && !(await listSites()).includes(host)) return { ok: false, error: "You can name at most 20 sites." };
  await db.insert(sites).values({ host }).onConflictDoNothing();
  cache = null;
  return { ok: true, host };
}

export async function removeSite(host: string): Promise<void> {
  await db.delete(sites).where(eq(sites.host, host));
  cache = null;
}

/** True if this address is on one of the owner's sites. */
export async function isOwnSite(url: string): Promise<boolean> {
  try {
    return (await listSites()).includes(new URL(url).host.toLowerCase());
  } catch {
    return false;
  }
}
