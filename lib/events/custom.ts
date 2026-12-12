// Events about contacts that come in through the API, such as "Started trial". Kept for 180 days.
// They never create a contact: an address Inboxmill does not know is stored with the event only.
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { contacts, customEvents } from "@/db/schema";
import { normalizeEmail, INVALID_EMAIL } from "@/lib/contacts/service";
import { contactData, emit } from "./emit";
import { enterFlows, eventKey, wakeFlows } from "@/lib/flows/enter";

export const KEEP_DAYS = 180;
/** Only events from the last 7 days start a flow, as with carts and browsing. */
const FLOW_DAYS = 7;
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
  let [row] = await db.insert(customEvents).values({ contactId: c?.id ?? null, email, name, properties, occurredAt: at, keyId: input.keyId ?? null }).returning();
  if (!c) {
    // The contact may have been added, and its own linking run, between the lookup and the insert.
    const [linked] = await db
      .update(customEvents)
      .set({ contactId: sql`(select ${contacts.id} from ${contacts} where ${contacts.email} = ${email})` })
      .where(and(eq(customEvents.id, row.id), isNull(customEvents.contactId)))
      .returning();
    if (linked) row = linked;
  }
  const contactId = row.contactId;
  const event: Tracked = { id: row.id, contact_id: row.contactId, name: row.name, occurred_at: row.occurredAt.toISOString() };
  // A flow that starts on this event takes the person in, once for every time it happens.
  // An event sent in later, as when an app fills in its history, is not a reason to write to someone now.
  if (contactId && at.getTime() >= now.getTime() - FLOW_DAYS * 86_400_000) {
    await wakeFlows(contactId, eventKey(name), at);
    await enterFlows({ type: "event", name }, contactId, `event:${row.id}`);
  }
  await emit("event.tracked", { event: { ...event, email, properties }, contact: contactId ? await contactData(contactId) : null });
  return { ok: true, event };
}

/** A contact's latest events, newest first. Also finds one stored unlinked for the same address, which a race with adding the contact can leave. */
export async function eventsOf(contactId: string, limit = 50) {
  const sameAddress = and(isNull(customEvents.contactId), eq(customEvents.email, sql`(select ${contacts.email} from ${contacts} where ${contacts.id} = ${contactId})`));
  return db.select().from(customEvents).where(or(eq(customEvents.contactId, contactId), sameAddress)).orderBy(desc(customEvents.occurredAt)).limit(limit);
}

export async function pruneCustomEvents(): Promise<void> {
  await db.delete(customEvents).where(sql`${customEvents.occurredAt} < now() - make_interval(days => ${KEEP_DAYS})`);
}
