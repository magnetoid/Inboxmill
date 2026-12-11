// Delivers queued webhook events. Each delivery is signed, claimed by one worker at a time, and tried
// again with growing pauses for about two days before it is given up.
import { createHmac } from "node:crypto";
import { and, eq, inArray, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import { webhookDeliveries, webhookEndpoints } from "@/db/schema";
import { decryptSecret } from "@/lib/crypto";
import { postJson } from "@/lib/net/safe-post";
import { m } from "@/lib/i18n/translate";

/** Pause before attempt n+1, in minutes. After the last one the delivery is given up. */
export const RETRY_MINUTES = [1, 5, 30, 120, 360, 720, 1440];
export const MAX_ATTEMPTS = RETRY_MINUTES.length + 1;
const STUCK_MS = 5 * 60_000;

/** The signature header: t is the time in seconds, v1 the HMAC-SHA256 of "t.body" with the address's secret. */
export function sign(secret: string, body: string, at: number = Math.floor(Date.now() / 1000)): string {
  return `t=${at},v1=${createHmac("sha256", secret).update(`${at}.${body}`).digest("hex")}`;
}

type Row = typeof webhookDeliveries.$inferSelect;

/** Never throws: a delivery that breaks before it is sent counts as a failed try, so it is given up in the end. */
async function deliverOne(d: Row, now: Date): Promise<void> {
  try {
    await attempt(d, now);
  } catch (e) {
    console.error("[webhooks] delivery broke:", e);
    const last = d.attempts >= MAX_ATTEMPTS;
    await db
      .update(webhookDeliveries)
      .set({ status: last ? "failed" : "waiting", error: m("Inboxmill could not prepare this delivery."), nextAttemptAt: last ? d.nextAttemptAt : new Date(now.getTime() + RETRY_MINUTES[d.attempts - 1] * 60_000) })
      .where(and(eq(webhookDeliveries.id, d.id), eq(webhookDeliveries.status, "sending")))
      .catch(() => {});
  }
}

async function attempt(d: Row, now: Date): Promise<void> {
  const [ep] = await db.select().from(webhookEndpoints).where(eq(webhookEndpoints.id, d.endpointId));
  const mine = and(eq(webhookDeliveries.id, d.id), eq(webhookDeliveries.status, "sending"));
  if (!ep || (ep.status !== "active" && d.event !== "ping")) {
    // Paused: try again later, without counting it.
    await db.update(webhookDeliveries).set({ status: "waiting", attempts: d.attempts - 1, nextAttemptAt: new Date(now.getTime() + 10 * 60_000) }).where(mine);
    return;
  }
  const body = JSON.stringify(d.payload);
  const r = await postJson(ep.url, body, {
    "user-agent": "Inboxmill-Webhooks/1",
    "inboxmill-event": d.event,
    "inboxmill-event-id": d.eventId,
    "inboxmill-delivery-id": d.id,
    "inboxmill-signature": sign(decryptSecret(ep.secret), body),
  });
  const ok = r.status !== null && r.status >= 200 && r.status < 300;
  if (ok) {
    await db.update(webhookDeliveries).set({ status: "delivered", responseStatus: r.status, error: null, deliveredAt: now }).where(mine);
    await db.update(webhookEndpoints).set({ lastSuccessAt: now }).where(eq(webhookEndpoints.id, ep.id));
    return;
  }
  const error = (r.error ?? `The address answered ${r.status}${r.status && r.status >= 300 && r.status < 400 ? " (a redirect, which is not followed)" : ""}.`).slice(0, 500);
  const last = d.attempts >= MAX_ATTEMPTS;
  await db
    .update(webhookDeliveries)
    .set({ status: last ? "failed" : "waiting", responseStatus: r.status, error, nextAttemptAt: last ? d.nextAttemptAt : new Date(now.getTime() + RETRY_MINUTES[d.attempts - 1] * 60_000) })
    .where(mine);
  await db.update(webhookEndpoints).set({ lastFailureAt: now, lastError: error }).where(eq(webhookEndpoints.id, ep.id));
}

/** Delivers what is due, a few at a time, until nothing is left or time runs out. */
export async function deliverRound(opts: { now?: () => Date; maxMs?: number } = {}): Promise<number> {
  const clock = opts.now ?? (() => new Date());
  const until = Date.now() + (opts.maxMs ?? 4 * 60_000);
  let done = 0;
  while (Date.now() < until) {
    const now = clock();
    const claimed = await db.execute<{ id: string }>(sql`update webhook_deliveries set status = 'sending', claimed_at = ${now}, attempts = attempts + 1
      where id in (select id from webhook_deliveries where status = 'waiting' and next_attempt_at <= ${now} order by next_attempt_at limit 10 for update skip locked) returning id`);
    if (!claimed.rows.length) break;
    const rows = await db.select().from(webhookDeliveries).where(inArray(webhookDeliveries.id, claimed.rows.map((r) => r.id)));
    await Promise.all(rows.map((d) => deliverOne(d, now)));
    done += rows.length;
  }
  return done;
}

/** A worker that died mid-delivery: put its claims back. The receiver may get that event twice; the event id tells. */
export async function recoverDeliveries(now: Date = new Date()): Promise<void> {
  await db.update(webhookDeliveries).set({ status: "waiting" }).where(and(eq(webhookDeliveries.status, "sending"), lte(webhookDeliveries.claimedAt, new Date(now.getTime() - STUCK_MS))));
}

export async function deliveriesDue(now: Date = new Date()): Promise<boolean> {
  const r = await db.execute(sql`select 1 from webhook_deliveries where status = 'waiting' and next_attempt_at <= ${now} limit 1`);
  return r.rows.length > 0;
}

export async function pruneDeliveries(): Promise<void> {
  await db.delete(webhookDeliveries).where(sql`${webhookDeliveries.createdAt} < now() - interval '30 days' and ${webhookDeliveries.status} in ('delivered', 'failed')`);
}
