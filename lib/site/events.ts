import { currentWorkspace } from "@/lib/workspace/context";
import { and, desc, eq, isNull, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { contacts, siteEvents, visitors, type SiteProduct } from "@/db/schema";
import { signToken, verifyToken } from "@/lib/crypto";
import { isOwnSite, listSites } from "./sites";
import type { FormSide, SideNumbers } from "./form-content";
import { cleanZone } from "@/lib/campaigns/timing";

export const SITE_EVENT_KINDS = ["page_view", "product_view", "form_view", "form_submit", "add_to_cart", "checkout", "remove_from_cart"] as const;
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

export function cleanProduct(p: unknown): SiteProduct | null {
  if (!p || typeof p !== "object") return null;
  const o = p as Record<string, unknown>;
  const price = typeof o.price === "number" ? o.price : typeof o.price === "string" ? Number(o.price) : NaN;
  const out: SiteProduct = { id: cut(o.id, 200), name: cut(o.name, 300), url: cleanUrl(o.url) ?? undefined, image: cleanUrl(o.image) ?? undefined, price: Number.isFinite(price) && price >= 0 ? price : undefined };
  return out.id || out.name ? out : null;
}

/** Stores one thing a visitor did. Returns false, storing nothing, for anything malformed. */
export async function recordEvent(input: { visitorId: string; kind: SiteEventKind; url: string; title?: string; product?: unknown; formId?: string; variant?: unknown; timeZone?: unknown }): Promise<boolean> {
  if (!UUID.test(String(input.visitorId)) || !(SITE_EVENT_KINDS as readonly string[]).includes(input.kind)) return false;
  const url = cleanUrl(input.url);
  // Anyone can call the endpoint. Only what happened on the owner's own sites is kept.
  if (!url || !(await isOwnSite(url))) return false;
  // A cart may not say what went in: the event still counts, the product is kept when it is given.
  const product = input.kind === "product_view" || input.kind === "add_to_cart" || input.kind === "remove_from_cart" ? cleanProduct(input.product) : null;
  if ((input.kind === "product_view" || input.kind === "remove_from_cart") && !product) return false;
  const formId = input.formId && UUID.test(input.formId) ? input.formId : null;
  if ((input.kind === "form_view" || input.kind === "form_submit") && !formId) return false;
  try {
    const [v] = await db
      .insert(visitors)
      .values({ id: input.visitorId })
      .onConflictDoUpdate({ target: visitors.id, set: { lastSeenAt: new Date() } })
      .returning({ contactId: visitors.contactId });
    await db.insert(siteEvents).values({ visitorId: input.visitorId, contactId: v.contactId, kind: input.kind, url, title: cut(input.title, 300) ?? null, product, formId, variant: formId && (input.variant === "a" || input.variant === "b") ? input.variant : null });
    if (v.contactId) await keepZone(v.contactId, input.timeZone);
    return true;
  } catch {
    // For example a form id that does not exist. A public endpoint drops it quietly.
    return false;
  }
}

/** Remembers where the person is, so campaigns can reach them at their own time of day. */
export async function keepZone(contactId: string, raw: unknown): Promise<void> {
  const zone = cleanZone(raw);
  if (zone) await db.update(contacts).set({ timeZone: zone }).where(and(eq(contacts.id, contactId), sql`${contacts.timeZone} is distinct from ${zone}`));
}

/**
 * From now on this browser is this contact, by a signup in it. What the browser did before, while nobody knew who it was, is theirs too.
 * One that a link in an email tied to this same contact stays known by the link: typing the address proves no more than the link did.
 */
export async function identify(visitorId: string, contactId: string): Promise<void> {
  if (!UUID.test(visitorId)) return;
  await db.transaction(async (tx) => {
    await tx.insert(visitors).values({ id: visitorId, contactId, knownBy: "signup" }).onConflictDoUpdate({
      target: visitors.id,
      set: { contactId, lastSeenAt: new Date(), knownBy: sql`case when ${visitors.contactId} = ${contactId}::uuid and ${visitors.knownBy} = 'link' then 'link' else 'signup' end` },
    });
    await tx.update(siteEvents).set({ contactId }).where(and(eq(siteEvents.visitorId, visitorId), isNull(siteEvents.contactId)));
    await tx.execute(sql`insert into wishlist_items (product_id, contact_id, created_at) select product_id, ${contactId}::uuid, created_at from wishlist_items where visitor_id = ${visitorId} on conflict (contact_id, product_id) do nothing`);
    await tx.execute(sql`delete from wishlist_items where visitor_id = ${visitorId}`);
  });
}

/**
 * The person confirmed from their own inbox, by the email sent at `sentAt`. The browser whose form asked for that email is theirs, also
 * when only a link had told us so before. The last one that asked, within the hour: anything older asked for another email.
 * When a browser nobody knows filled in such a form in that hour, it may have been the person, and the known one somebody they forwarded
 * an email to. Then nothing changes: such a browser only may not replace a number.
 */
export async function provenBySignup(contactId: string, sentAt: Date): Promise<void> {
  const at = sql`${sentAt.toISOString()}::timestamptz`;
  await db.execute(sql`update visitors set known_by = 'signup' where contact_id = ${contactId} and known_by = 'link' and id = (
    select e.visitor_id from site_events e join forms f on f.id = e.form_id and f.confirm
    where e.contact_id = ${contactId} and e.kind = 'form_submit' and e.created_at > ${at} - interval '1 hour' and e.created_at <= ${at} + interval '1 minute'
    order by e.created_at desc limit 1)
    and not exists (select 1 from site_events e join forms f on f.id = e.form_id and f.confirm
    where e.contact_id is null and e.kind = 'form_submit' and e.created_at > ${at} - interval '1 hour' and e.created_at <= ${at} + interval '1 minute')`);
}

const TOKEN_DAYS = 7;
/** Goes on links in emails. Carries when it was made: a link found weeks later no longer names anyone. */
export const identifyToken = (contactId: string) => signToken({ k: "v", s: contactId, l: Date.now().toString(36) });

/**
 * The script hands back the token it found on a link from an email. Only a fresh token signed for this purpose counts.
 * A browser that already belongs to a contact stays theirs, and what it did before stays anonymous: links get forwarded.
 */
export async function identifyByToken(visitorId: string, token: unknown): Promise<boolean> {
  const t = typeof token === "string" ? verifyToken(token) : null;
  if (t?.k !== "v" || !t.l || !UUID.test(visitorId)) return false;
  const age = Date.now() - parseInt(t.l, 36);
  if (!(age >= -60_000 && age <= TOKEN_DAYS * 86_400_000)) return false;
  try {
    await db
      .insert(visitors)
      .values({ id: visitorId, contactId: t.s, knownBy: "link" })
      .onConflictDoUpdate({ target: visitors.id, set: { contactId: t.s, knownBy: "link", lastSeenAt: new Date() }, setWhere: isNull(visitors.contactId) });
    const [v] = await db.select({ contactId: visitors.contactId }).from(visitors).where(eq(visitors.id, visitorId));
    return v?.contactId === t.s;
  } catch {
    return false; // the contact was deleted
  }
}

/** Per workspace database. */
const hostsCache = new Map<string, { at: number; hosts: string[]; last: Date | null }>();
/** Which of the owner's sites the script has been seen on in the last 30 days. Cached for a minute. */
export async function siteSeen(fresh = process.env.NODE_ENV === "test"): Promise<{ hosts: string[]; last: Date | null }> {
  const key = (await currentWorkspace()).database ?? "";
  const hit = hostsCache.get(key);
  if (!fresh && hit && Date.now() - hit.at < 60_000) return hit;
  const r = await db.execute<{ host: string; last: Date }>(
    sql`select substring(url from '^https?://([^/]+)') as host, max(created_at) as last from site_events where created_at > now() - interval '30 days' group by 1 order by 2 desc limit 20`,
  );
  const own = await listSites();
  const seen = { at: Date.now(), hosts: r.rows.map((x) => x.host).filter((h) => own.includes(h)), last: r.rows[0] ? new Date(r.rows[0].last) : null };
  hostsCache.set(key, seen);
  return seen;
}

/** Adds the visitor token to a link from an email, but only when the link leads to one of the owner's own sites. */
export async function withIdentity(url: string, contactId: string): Promise<string> {
  if (!(await isOwnSite(url))) return url;
  // Appended by hand: the owner's own query must arrive exactly as written (signed links break otherwise).
  const at = url.indexOf("#");
  const base = at < 0 ? url : url.slice(0, at);
  return `${base}${base.includes("?") ? "&" : "?"}_im=${identifyToken(contactId)}${at < 0 ? "" : url.slice(at)}`;
}

export async function formStats(): Promise<Map<string, { views: number; signups: number }>> {
  const r = await db.execute<{ form_id: string; views: number; signups: number }>(
    sql`select form_id, count(*) filter (where kind = 'form_view')::int as views, count(*) filter (where kind = 'form_submit')::int as signups from site_events where form_id is not null group by form_id`,
  );
  return new Map(r.rows.map((x) => [x.form_id, { views: x.views, signups: x.signups }]));
}

/** How each version of a form under an A/B test does, since the test began: people who saw it, and how many of them signed up. Page loads do not count. */
export async function formTestStats(formId: string, since: Date | null): Promise<Record<FormSide, SideNumbers>> {
  const r = await db.execute<{ variant: FormSide; views: number; signups: number }>(
    sql`select variant, count(*)::int as views, count(*) filter (where signed)::int as signups from (
          select variant, visitor_id, bool_or(kind = 'form_view') as saw, bool_or(kind = 'form_submit') as signed from site_events
          where form_id = ${formId} and variant is not null and kind in ('form_view', 'form_submit') and created_at >= ${(since ?? new Date(0)).toISOString()}::timestamptz
          group by variant, visitor_id) v
        where saw group by variant`,
  );
  const of = (v: FormSide) => r.rows.find((x) => x.variant === v);
  return { a: { views: of("a")?.views ?? 0, signups: of("a")?.signups ?? 0 }, b: { views: of("b")?.views ?? 0, signups: of("b")?.signups ?? 0 } };
}

export async function contactActivity(contactId: string, limit = 50) {
  return db
    .select({ id: siteEvents.id, kind: siteEvents.kind, url: siteEvents.url, title: siteEvents.title, product: siteEvents.product, at: siteEvents.createdAt })
    .from(siteEvents)
    .where(eq(siteEvents.contactId, contactId))
    .orderBy(desc(siteEvents.createdAt))
    .limit(limit);
}

/**
 * Removes old activity, and visitors nobody has seen since. Two dates outlive it, without what the person looked at:
 * their last visit (who stopped reading) and their first signup through each form (what the form earned). Returns how many events went.
 */
export async function pruneSiteEvents(days = 180): Promise<number> {
  const before = new Date(Date.now() - days * 86_400_000);
  return db.transaction(async (tx) => {
    const old = sql`created_at < ${before.toISOString()}::timestamptz and contact_id is not null`;
    await tx.execute(sql`update contacts c set last_visit_at = greatest(c.last_visit_at, v.at) from (select contact_id, max(created_at) as at from site_events where ${old} group by 1) v where v.contact_id = c.id`);
    await tx.execute(sql`insert into form_signups (form_id, contact_id, at) select form_id, contact_id, min(created_at) from site_events where ${old} and kind = 'form_submit' and form_id is not null group by 1, 2
      on conflict (form_id, contact_id) do update set at = least(form_signups.at, excluded.at)`);
    const r = await tx.delete(siteEvents).where(lt(siteEvents.createdAt, before));
    await tx.delete(visitors).where(lt(visitors.lastSeenAt, before));
    return r.rowCount ?? 0;
  });
}
