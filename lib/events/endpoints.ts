// The owner's webhook addresses. Only the owner manages them, in Settings: an agent or API key never can,
// since an address receives contact details.
import { randomBytes } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { webhookDeliveries, webhookEndpoints } from "@/db/schema";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { checkUrl } from "@/lib/net/safe-post";
import { enqueue, JOBS } from "@/lib/queue";
import { emit, isEventType } from "./emit";
import { m } from "@/lib/i18n/translate";

export const MAX_ENDPOINTS = 20;
export type Endpoint = Omit<typeof webhookEndpoints.$inferSelect, "secret">;
type R<T = object> = ({ ok: true } & T) | { ok: false; error: string };

const newSecret = () => `whsec_${randomBytes(24).toString("base64url")}`;
const view = ({ secret: _secret, ...rest }: typeof webhookEndpoints.$inferSelect): Endpoint => rest;

function cleanEvents(events: string[]): string[] | null {
  const list = [...new Set(events)];
  return list.length && list.every(isEventType) ? list : null;
}

export async function listEndpoints(): Promise<Endpoint[]> {
  return (await db.select().from(webhookEndpoints).orderBy(webhookEndpoints.createdAt)).map(view);
}

/** Adds an address. The secret is returned here, and can be shown again from Settings. */
export async function addEndpoint(url: string, events: string[]): Promise<R<{ endpoint: Endpoint; secret: string }>> {
  const list = cleanEvents(events);
  if (!list) return { ok: false, error: m("Choose at least one event.") };
  const bad = await checkUrl(url.trim());
  if (bad) return { ok: false, error: bad };
  if ((await db.$count(webhookEndpoints)) >= MAX_ENDPOINTS) return { ok: false, error: `You can have at most ${MAX_ENDPOINTS} webhook addresses.` };
  const secret = newSecret();
  const [row] = await db.insert(webhookEndpoints).values({ url: url.trim(), events: list, secret: encryptSecret(secret) }).returning();
  return { ok: true, endpoint: view(row), secret };
}

export async function updateEndpoint(id: string, patch: { url?: string; events?: string[]; status?: "active" | "paused" }): Promise<R> {
  const set: Partial<typeof webhookEndpoints.$inferInsert> = {};
  if (patch.events) {
    const list = cleanEvents(patch.events);
    if (!list) return { ok: false, error: m("Choose at least one event.") };
    set.events = list;
  }
  if (patch.url !== undefined) {
    const bad = await checkUrl(patch.url.trim());
    if (bad) return { ok: false, error: bad };
    set.url = patch.url.trim();
  }
  if (patch.status) set.status = patch.status;
  const done = await db.update(webhookEndpoints).set(set).where(eq(webhookEndpoints.id, id)).returning({ id: webhookEndpoints.id });
  return done.length ? { ok: true } : { ok: false, error: m("That address is gone.") };
}

export async function revealSecret(id: string): Promise<string | null> {
  const [row] = await db.select({ secret: webhookEndpoints.secret }).from(webhookEndpoints).where(eq(webhookEndpoints.id, id));
  return row ? decryptSecret(row.secret) : null;
}

/** A new secret. The old one stops working at once. */
export async function rotateSecret(id: string): Promise<string | null> {
  const secret = newSecret();
  const done = await db.update(webhookEndpoints).set({ secret: encryptSecret(secret) }).where(eq(webhookEndpoints.id, id)).returning({ id: webhookEndpoints.id });
  return done.length ? secret : null;
}

export async function deleteEndpoint(id: string): Promise<void> {
  await db.delete(webhookEndpoints).where(eq(webhookEndpoints.id, id));
}

/** Sends a "ping" event to this address only, even while it is paused. */
export async function sendPing(id: string): Promise<R> {
  const n = await emit("ping", { message: "A test from Inboxmill." }, { endpointId: id });
  return n ? { ok: true } : { ok: false, error: m("That address is gone.") };
}

export async function listDeliveries(endpointId: string, limit = 25) {
  return db.select().from(webhookDeliveries).where(eq(webhookDeliveries.endpointId, endpointId)).orderBy(desc(webhookDeliveries.createdAt)).limit(limit);
}

/** Tries a given-up delivery again from the start. */
export async function redeliver(deliveryId: string): Promise<R> {
  const done = await db
    .update(webhookDeliveries)
    .set({ status: "waiting", attempts: 0, nextAttemptAt: new Date(), error: null })
    .where(and(eq(webhookDeliveries.id, deliveryId), eq(webhookDeliveries.status, "failed")))
    .returning({ id: webhookDeliveries.id });
  if (!done.length) return { ok: false, error: m("Only a delivery that was given up can be sent again.") };
  await enqueue(JOBS.webhookDeliver, {}, { singletonKey: "round" }).catch(() => {});
  return { ok: true };
}
