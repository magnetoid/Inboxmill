// Things that happen in Inboxmill, told to the owner's webhook addresses. emit() only writes rows and
// asks the worker to deliver them, so the caller never waits on someone else's server.
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { contacts, webhookDeliveries, webhookEndpoints } from "@/db/schema";
import { enqueue, JOBS } from "@/lib/queue";
import { m } from "@/lib/i18n/translate";

export const EVENT_TYPES = {
  "contact.subscribed": m("Someone is subscribed: added with consent, confirmed a signup, or re-subscribed by you."),
  "contact.unsubscribed": m("Someone unsubscribed, or was unsubscribed."),
  "contact.bounced": m("Email to someone bounced for good."),
  "contact.complained": m("Someone reported an email as spam."),
  "form.submitted": m("Someone signed up through one of your forms (they may still have to confirm)."),
  "campaign.sent": m("A campaign finished sending."),
  "review.written": m("Someone wrote or changed a review of a product."),
  "wishlist.added": m("A contact put a product on their wish list."),
  "event.tracked": m("An event about a contact came in through the API."),
  "flow.step": m("Someone reached a webhook step of a flow. Goes only to the address that step names."),
} as const;
export type EventType = keyof typeof EVENT_TYPES;
export const isEventType = (t: string): t is EventType => t in EVENT_TYPES;

/** Queues one event for every active address that wants it. Never throws: a webhook must not break the thing it reports. */
export async function emit(type: EventType | "ping", data: Record<string, unknown>, opts: { endpointId?: string } = {}): Promise<number> {
  try {
    const targets = await db
      .select({ id: webhookEndpoints.id })
      .from(webhookEndpoints)
      .where(opts.endpointId ? eq(webhookEndpoints.id, opts.endpointId) : and(eq(webhookEndpoints.status, "active"), sql`${type} = any(${webhookEndpoints.events})`));
    if (!targets.length) return 0;
    const eventId = `evt_${randomUUID().replace(/-/g, "")}`;
    const payload = { id: eventId, type, created_at: new Date().toISOString(), data };
    await db.insert(webhookDeliveries).values(targets.map((t) => ({ endpointId: t.id, eventId, event: type, payload })));
    await enqueue(JOBS.webhookDeliver, {}, { singletonKey: "round" }).catch(() => {});
    return targets.length;
  } catch (e) {
    console.error(`[webhooks] could not queue ${type}:`, e);
    return 0;
  }
}

/** A contact as webhooks show it. */
export async function contactData(contactId: string): Promise<Record<string, unknown> | null> {
  const [c] = await db.select().from(contacts).where(eq(contacts.id, contactId));
  if (!c) return null;
  return { id: c.id, email: c.email, first_name: c.firstName, last_name: c.lastName, status: c.status, source: c.source, created_at: c.createdAt.toISOString() };
}

/** Emits a contact event, but only when an address wants it: the contact is read only then. */
export async function emitContact(type: EventType, contactId: string, extra: Record<string, unknown> = {}): Promise<void> {
  try {
    const [wanted] = await db.select({ id: webhookEndpoints.id }).from(webhookEndpoints).where(and(eq(webhookEndpoints.status, "active"), sql`${type} = any(${webhookEndpoints.events})`)).limit(1);
    if (!wanted) return;
    const contact = await contactData(contactId);
    if (contact) await emit(type, { contact, ...extra });
  } catch (e) {
    console.error(`[webhooks] could not queue ${type}:`, e);
  }
}
