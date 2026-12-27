import { and, desc, eq, isNotNull, isNull, like, lt, or, sql } from "drizzle-orm";
import { withIdentity } from "@/lib/site/events";
import { db } from "@/db";
import { getConnection, noteState } from "@/lib/connectors/store";
import { campaigns, contacts, events, links, sends } from "@/db/schema";
import { tracking, withUtm } from "@/lib/tracking";
import { wakeFlows } from "@/lib/flows/enter";
import { blockDeleted, hiddenAddress, hiddenPart, setStatus } from "@/lib/contacts/service";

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

/** So many opens, and so many clicks, are kept of one email. More say nothing new, and its address could be asked for without end. */
export const MAX_EVENTS = 50;

/**
 * Keeps an open or a click. The first of an email, and the first on each of its links, is always kept. `busy`: the caller asks for very
 * much, so only those are. Past the limit the newest one moves to now instead (at most once a minute), so when they last read is still known.
 */
async function keepEvent(e: { sendId: string; campaignId: string; kind: "open" | "auto_open" | "click"; linkId?: string; meta?: Record<string, unknown> }, busy: boolean): Promise<void> {
  const same = and(eq(events.sendId, e.sendId), eq(events.kind, e.kind), e.linkId ? eq(events.linkId, e.linkId) : undefined);
  const [first] = await db.select({ id: events.id, at: events.createdAt }).from(events).where(same).orderBy(desc(events.createdAt)).limit(1);
  if (first) {
    if (busy) return;
    if ((await db.$count(events, and(eq(events.sendId, e.sendId), eq(events.kind, e.kind)))) >= MAX_EVENTS) {
      if (Date.now() - first.at.getTime() > 60_000) await db.update(events).set({ createdAt: new Date() }).where(eq(events.id, first.id));
      return;
    }
  }
  await db.insert(events).values(e);
}

/**
 * Records an open. The first one also stamps the send row. A load that comes too soon to be a person is
 * kept as "auto_open", which no number, filter or A/B test counts. `agent` is the program that asked for the image.
 */
export async function recordOpen(sendId: string, agent?: string | null, busy = false): Promise<boolean> {
  const send = await findSend(sendId);
  if (!send) return false;
  const automatic = isAutomatic(send);
  await keepEvent({ sendId, campaignId: send.campaignId, kind: automatic ? "auto_open" : "open", meta: agent ? { agent: agent.slice(0, 300) } : {} }, busy);
  if (automatic) return true;
  await db.update(sends).set({ firstOpenedAt: sql`now()` }).where(and(eq(sends.id, sendId), isNull(sends.firstOpenedAt)));
  await wake(send.contactId);
  return true;
}

/** Nothing reads automatic opens, so they are not kept for long. Returns how many went. */
export async function pruneAutoOpens(days = 30): Promise<number> {
  const r = await db.delete(events).where(and(eq(events.kind, "auto_open"), lt(events.createdAt, new Date(Date.now() - days * 86_400_000))));
  return r.rowCount ?? 0;
}

/** Records a click and returns where to send the person, or null if the link is not part of that send's campaign. */
export async function recordClick(sendId: string, linkId: string, busy = false): Promise<string | null> {
  const send = await findSend(sendId);
  if (!send || !isUuid(linkId)) return null;
  const [link] = await db.select({ url: links.url, campaign: campaigns.name }).from(links).innerJoin(campaigns, eq(campaigns.id, links.campaignId)).where(and(eq(links.id, linkId), eq(links.campaignId, send.campaignId)));
  if (!link) return null;
  // The address was stored as written in the HTML, where "&" appears as "&amp;".
  const written = link.url.replace(/&amp;/g, "&");
  if (!/^https?:\/\//i.test(written)) return null;
  const url = withUtm(written, link.campaign, await tracking());
  await keepEvent({ sendId, campaignId: send.campaignId, kind: "click", linkId }, busy);
  await db
    .update(sends)
    .set({ firstClickedAt: sql`coalesce(${sends.firstClickedAt}, now())`, firstOpenedAt: sql`coalesce(${sends.firstOpenedAt}, now())` })
    .where(and(eq(sends.id, sendId), or(isNull(sends.firstClickedAt), isNull(sends.firstOpenedAt))));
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
  else await blockDeleted(send, "unsubscribed");
  const [already] = await db.select({ id: events.id }).from(events).where(and(eq(events.sendId, sendId), eq(events.kind, "unsubscribe"))).limit(1);
  if (!already) await db.insert(events).values({ sendId, campaignId: send.campaignId, kind: "unsubscribe" });
  return true;
}

/**
 * Records a bounce or complaint reported by the provider. Only acts when the provider's message id
 * and the address match an email we sent, so a made-up notice cannot suppress anyone.
 * A temporary bounce is recorded but changes nothing. An email to someone deleted since is found by what is kept of their address.
 */
export async function recordBounce(email: string, providerMessageId: string, kind: "bounce" | "complaint", opts: { permanent?: boolean; detail?: string } = {}): Promise<boolean> {
  const address = email.trim().toLowerCase();
  const [send] = await db.select().from(sends).where(and(eq(sends.providerMessageId, providerMessageId), or(eq(sends.email, address), and(isNull(sends.contactId), like(sends.email, `${hiddenAddress(address)}-%`)))));
  if (!send) return false;
  const permanent = kind === "complaint" || opts.permanent !== false;
  // What the mail server said often quotes the address: not kept for someone who was deleted.
  await db.insert(events).values({ sendId: send.id, campaignId: send.campaignId, kind, meta: { permanent, ...(opts.detail && !hiddenPart(send.email) ? { detail: opts.detail.slice(0, 300) } : {}) } });
  if (!permanent) return true;
  const status = kind === "complaint" ? "complained" : "bounced";
  await db.update(sends).set({ status }).where(eq(sends.id, send.id));
  if (send.contactId) await setStatus(send.contactId, status, { campaignId: send.campaignId });
  else await blockDeleted(send, status, address);
  return true;
}

export async function noteProviderNotification() {
  const c = await getConnection("mail");
  if (c?.connector === "ses") await noteState(c.id, { lastNotificationAt: new Date().toISOString() });
}
