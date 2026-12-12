import { and, eq, isNotNull, sql } from "drizzle-orm";
import { withIdentity } from "@/lib/site/events";
import { db } from "@/db";
import { getConnection, noteState } from "@/lib/connectors/store";
import { campaigns, contacts, events, links, sends } from "@/db/schema";
import { tracking, withUtm } from "@/lib/tracking";
import { wakeFlows } from "@/lib/flows/enter";
import { setStatus } from "@/lib/contacts/service";
import { addSuppression } from "@/lib/contacts/suppression";

const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

async function findSend(sendId: string) {
  if (!isUuid(sendId)) return null;
  const [row] = await db.select().from(sends).where(eq(sends.id, sendId));
  return row ?? null;
}

/** They are reading again: campaigns reach them from now on. */
const wake = (contactId: string | null) => (contactId ? db.update(contacts).set({ quietAt: null }).where(and(eq(contacts.id, contactId), isNotNull(contacts.quietAt))) : null);

/** Mail services load images by themselves, often within a second or two. Nobody has read the email by then. */
const AUTOMATIC_MS = 10_000;

/** The image was loaded before the send was written down, or seconds after it. */
const isAutomatic = (send: typeof sends.$inferSelect): boolean =>
  send.sentAt ? Date.now() - send.sentAt.getTime() < AUTOMATIC_MS : ["queued", "sending", "handing"].includes(send.status);

/**
 * Records an open. The first one also stamps the send row. A load that comes too soon to be a person is
 * kept as "auto_open", which no number, filter or A/B test counts. `agent` is the program that asked for the image.
 */
export async function recordOpen(sendId: string, agent?: string | null): Promise<boolean> {
  const send = await findSend(sendId);
  if (!send) return false;
  const automatic = isAutomatic(send);
  await db.insert(events).values({ sendId, campaignId: send.campaignId, kind: automatic ? "auto_open" : "open", meta: agent ? { agent: agent.slice(0, 300) } : {} });
  if (automatic) return true;
  await db.update(sends).set({ firstOpenedAt: sql`coalesce(${sends.firstOpenedAt}, now())` }).where(eq(sends.id, sendId));
  await wake(send.contactId);
  return true;
}

/** Records a click and returns where to send the person, or null if the link is not part of that send's campaign. */
export async function recordClick(sendId: string, linkId: string): Promise<string | null> {
  const send = await findSend(sendId);
  if (!send || !isUuid(linkId)) return null;
  const [link] = await db.select({ url: links.url, campaign: campaigns.name }).from(links).innerJoin(campaigns, eq(campaigns.id, links.campaignId)).where(and(eq(links.id, linkId), eq(links.campaignId, send.campaignId)));
  if (!link) return null;
  // The address was stored as written in the HTML, where "&" appears as "&amp;".
  const written = link.url.replace(/&amp;/g, "&");
  if (!/^https?:\/\//i.test(written)) return null;
  const url = withUtm(written, link.campaign, await tracking());
  await db.insert(events).values({ sendId, campaignId: send.campaignId, kind: "click", linkId });
  await db
    .update(sends)
    .set({ firstClickedAt: sql`coalesce(${sends.firstClickedAt}, now())`, firstOpenedAt: sql`coalesce(${sends.firstOpenedAt}, now())` })
    .where(eq(sends.id, sendId));
  await wake(send.contactId);
  if (send.contactId) await wakeFlows(send.contactId, "click");
  // On the shop's own site the script can then tell who is visiting. Other sites get the link untouched.
  return send.contactId ? withIdentity(url, send.contactId) : url;
}

/** Unsubscribes the person this send went to. Safe to call more than once. */
export async function recordUnsubscribe(sendId: string): Promise<boolean> {
  const send = await findSend(sendId);
  if (!send) return false;
  if (send.contactId) await setStatus(send.contactId, "unsubscribed", { campaignId: send.campaignId });
  else await addSuppression(send.email, "unsubscribed", send.campaignId);
  const [already] = await db.select({ id: events.id }).from(events).where(and(eq(events.sendId, sendId), eq(events.kind, "unsubscribe"))).limit(1);
  if (!already) await db.insert(events).values({ sendId, campaignId: send.campaignId, kind: "unsubscribe" });
  return true;
}

/**
 * Records a bounce or complaint reported by the provider. Only acts when the provider's message id
 * and the address match an email we sent, so a made-up notice cannot suppress anyone.
 * A temporary bounce is recorded but changes nothing.
 */
export async function recordBounce(email: string, providerMessageId: string, kind: "bounce" | "complaint", opts: { permanent?: boolean; detail?: string } = {}): Promise<boolean> {
  const address = email.trim().toLowerCase();
  const [send] = await db.select().from(sends).where(and(eq(sends.providerMessageId, providerMessageId), eq(sends.email, address)));
  if (!send) return false;
  const permanent = kind === "complaint" || opts.permanent !== false;
  await db.insert(events).values({ sendId: send.id, campaignId: send.campaignId, kind, meta: { permanent, ...(opts.detail ? { detail: opts.detail.slice(0, 300) } : {}) } });
  if (!permanent) return true;
  const status = kind === "complaint" ? "complained" : "bounced";
  await db.update(sends).set({ status }).where(eq(sends.id, send.id));
  if (send.contactId) await setStatus(send.contactId, status, { campaignId: send.campaignId });
  else await addSuppression(address, status, send.campaignId);
  return true;
}

export async function noteProviderNotification() {
  const c = await getConnection("mail");
  if (c?.connector === "ses") await noteState(c.id, { lastNotificationAt: new Date().toISOString() });
}
