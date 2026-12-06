import { and, desc, eq, isNull, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { siteEvents, visitors, type SiteProduct } from "@/db/schema";
import { signToken, verifyToken } from "@/lib/crypto";

export const SITE_EVENT_KINDS = ["page_view", "product_view", "form_view", "form_submit"] as const;
export type SiteEventKind = (typeof SITE_EVENT_KINDS)[number];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const cut = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);

/** The page address without query and fragment: those can carry personal data such as an email address. */
function cleanUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return `${u.origin}${u.pathname}`.slice(0, 2000);
  } catch {
    return null;
  }
}

function cleanProduct(p: unknown): SiteProduct | null {
  if (!p || typeof p !== "object") return null;
  const o = p as Record<string, unknown>;
  const price = typeof o.price === "number" ? o.price : typeof o.price === "string" ? Number(o.price) : NaN;
  const out: SiteProduct = { id: cut(o.id, 200), name: cut(o.name, 300), url: cleanUrl(o.url) ?? undefined, image: cleanUrl(o.image) ?? undefined, price: Number.isFinite(price) && price >= 0 ? price : undefined };
  return out.id || out.name ? out : null;
}

/** Stores one thing a visitor did. Returns false, storing nothing, for anything malformed. */
export async function recordEvent(input: { visitorId: string; kind: SiteEventKind; url: string; title?: string; product?: unknown; formId?: string }): Promise<boolean> {
  if (!UUID.test(String(input.visitorId)) || !(SITE_EVENT_KINDS as readonly string[]).includes(input.kind)) return false;
  const url = cleanUrl(input.url);
  if (!url) return false;
  const product = input.kind === "product_view" ? cleanProduct(input.product) : null;
  if (input.kind === "product_view" && !product) return false;
  const formId = input.formId && UUID.test(input.formId) ? input.formId : null;
  if ((input.kind === "form_view" || input.kind === "form_submit") && !formId) return false;
  try {
    const [v] = await db
      .insert(visitors)
      .values({ id: input.visitorId })
      .onConflictDoUpdate({ target: visitors.id, set: { lastSeenAt: new Date() } })
      .returning({ contactId: visitors.contactId });
    await db.insert(siteEvents).values({ visitorId: input.visitorId, contactId: v.contactId, kind: input.kind, url, title: cut(input.title, 300) ?? null, product, formId });
    return true;
  } catch {
    // For example a form id that does not exist. A public endpoint drops it quietly.
    return false;
  }
}

/** From now on this browser is this contact. What the browser did before, while nobody knew who it was, is theirs too. */
export async function identify(visitorId: string, contactId: string): Promise<void> {
  if (!UUID.test(visitorId)) return;
  await db.transaction(async (tx) => {
    await tx.insert(visitors).values({ id: visitorId, contactId }).onConflictDoUpdate({ target: visitors.id, set: { contactId, lastSeenAt: new Date() } });
    await tx.update(siteEvents).set({ contactId }).where(and(eq(siteEvents.visitorId, visitorId), isNull(siteEvents.contactId)));
  });
}

export const identifyToken = (contactId: string) => signToken({ k: "v", s: contactId });

/** The script hands back the token it found on a link from an email. Only a token signed for this purpose counts. */
export async function identifyByToken(visitorId: string, token: unknown): Promise<boolean> {
  const t = typeof token === "string" ? verifyToken(token) : null;
  if (t?.k !== "v" || !UUID.test(visitorId)) return false;
  try {
    await identify(visitorId, t.s);
    return true;
  } catch {
    return false; // the contact was deleted
  }
}

let hostsCache: { at: number; hosts: string[]; last: Date | null } | null = null;
/** Where the script has been seen in the last 30 days. Cached for a minute. */
export async function siteSeen(fresh = process.env.NODE_ENV === "test"): Promise<{ hosts: string[]; last: Date | null }> {
  if (!fresh && hostsCache && Date.now() - hostsCache.at < 60_000) return hostsCache;
  const r = await db.execute<{ host: string; last: Date }>(
    sql`select substring(url from '^https?://([^/]+)') as host, max(created_at) as last from site_events where created_at > now() - interval '30 days' group by 1 order by 2 desc limit 20`,
  );
  hostsCache = { at: Date.now(), hosts: r.rows.map((x) => x.host), last: r.rows[0] ? new Date(r.rows[0].last) : null };
  return hostsCache;
}

/** Adds the visitor token to a link from an email, but only when the link leads to a site that runs the script. */
export async function withIdentity(url: string, contactId: string): Promise<string> {
  try {
    const u = new URL(url);
    if (!(await siteSeen()).hosts.includes(u.host)) return url;
    u.searchParams.set("_im", identifyToken(contactId));
    return u.toString();
  } catch {
    return url;
  }
}

export async function formStats(): Promise<Map<string, { views: number; signups: number }>> {
  const r = await db.execute<{ form_id: string; views: number; signups: number }>(
    sql`select form_id, count(*) filter (where kind = 'form_view')::int as views, count(*) filter (where kind = 'form_submit')::int as signups from site_events where form_id is not null group by form_id`,
  );
  return new Map(r.rows.map((x) => [x.form_id, { views: x.views, signups: x.signups }]));
}

export async function contactActivity(contactId: string, limit = 50) {
  return db
    .select({ id: siteEvents.id, kind: siteEvents.kind, url: siteEvents.url, title: siteEvents.title, product: siteEvents.product, at: siteEvents.createdAt })
    .from(siteEvents)
    .where(eq(siteEvents.contactId, contactId))
    .orderBy(desc(siteEvents.createdAt))
    .limit(limit);
}

/** Removes old activity, and visitors nobody has seen since. Returns how many events went. */
export async function pruneSiteEvents(days = 180): Promise<number> {
  const before = new Date(Date.now() - days * 86_400_000);
  const r = await db.delete(siteEvents).where(lt(siteEvents.createdAt, before));
  await db.delete(visitors).where(lt(visitors.lastSeenAt, before));
  return r.rowCount ?? 0;
}
