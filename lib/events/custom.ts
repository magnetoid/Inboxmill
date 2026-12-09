// Events about contacts that come in through the API, such as "Started trial". Kept for 180 days.
// They never create a contact: an address Inboxmill does not know is stored with the event only.
import { desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { contacts, customEvents } from "@/db/schema";
import { normalizeEmail, INVALID_EMAIL } from "@/lib/contacts/service";
import { contactData, emit } from "./emit";

export const KEEP_DAYS = 180;
const MAX_PROPERTIES_BYTES = 8_000;

export type TrackInput = { email: string; name: string; properties?: Record<string, unknown>; occurredAt?: Date; keyId?: string | null };
export type Tracked = { id: string; contact_id: string | null; name: string; occurred_at: string };

/** Records one event. Returns an error in plain words when the input will not do. */
export async function trackEvent(input: TrackInput, now: Date = new Date()): Promise<{ ok: true; event: Tracked } | { ok: false; error: string }> {
  const email = normalizeEmail(input.email);
  if (!email) return { ok: false, error: INVALID_EMAIL };
  const name = input.name.trim();
  if (!name || name.length > 100) return { ok: false, error: "Give the event a name of at most 100 characters." };
  const properties = input.properties ?? {};
  if (JSON.stringify(properties).length > MAX_PROPERTIES_BYTES) return { ok: false, error: "The properties are too large: keep them under 8 KB." };
  const at = input.occurredAt ?? now;
  if (Number.isNaN(at.getTime()) || at.getTime() > now.getTime() + 3600_000 || at.getTime() < now.getTime() - KEEP_DAYS * 86_400_000)
    return { ok: false, error: `The time must be within the last ${KEEP_DAYS} days and not in the future.` };
  const [c] = await db.select({ id: contacts.id }).from(contacts).where(eq(contacts.email, email));
  const [row] = await db.insert(customEvents).values({ contactId: c?.id ?? null, email, name, properties, occurredAt: at, keyId: input.keyId ?? null }).returning();
  const event: Tracked = { id: row.id, contact_id: row.contactId, name: row.name, occurred_at: row.occurredAt.toISOString() };
  await emit("event.tracked", { event: { ...event, email, properties }, contact: c ? await contactData(c.id) : null });
  return { ok: true, event };
}

/** A contact's latest events, newest first. */
export async function eventsOf(contactId: string, limit = 50) {
  return db.select().from(customEvents).where(eq(customEvents.contactId, contactId)).orderBy(desc(customEvents.occurredAt)).limit(limit);
}

export async function pruneCustomEvents(): Promise<void> {
  await db.delete(customEvents).where(sql`${customEvents.occurredAt} < now() - make_interval(days => ${KEEP_DAYS})`);
}
