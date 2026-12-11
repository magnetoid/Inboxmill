import { desc, eq, inArray, sql } from "drizzle-orm";
import { generateVAPIDKeys, sendNotification } from "web-push";
import { db } from "@/db";
import { messages, pushSubscriptions, settings, visitors } from "@/db/schema";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { env } from "@/lib/env";
import { isOwnSite } from "@/lib/site/sites";
import { readSetting } from "./settings";
import type { Delivery } from "./deliver";
import { m } from "@/lib/i18n/translate";

export type PushJob = { endpoint: string; keys: { p256dh: string; auth: string }; payload: { title: string; text: string; url: string } };
export type PushResult = { ok: true } | { ok: false; gone?: boolean; error?: string };
type Sender = (job: PushJob) => Promise<PushResult>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * The push services of the browser makers. The server posts to the address a browser hands in,
 * so only these are accepted: anything else could point the server at a machine it should not call.
 */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/, /\.push\.apple\.com$/];
const MAX_PER_VISITOR = 5;

type Keys = { publicKey: string; privateKey: string };
async function vapid(): Promise<Keys> {
  let stored = await readSetting<Keys>("vapid");
  if (!stored) {
    const made = generateVAPIDKeys();
    // Two requests at once must end with the same pair: the first to write wins.
    await db.insert(settings).values({ key: "vapid", value: { publicKey: made.publicKey, privateKey: encryptSecret(made.privateKey) } }).onConflictDoNothing();
    stored = (await readSetting<Keys>("vapid"))!;
  }
  return { publicKey: stored.publicKey, privateKey: decryptSecret(stored.privateKey) };
}

/** The half of the key pair a browser needs to subscribe. Made on first use. */
export const vapidPublicKey = async () => (await vapid()).publicKey;

/** Keeps the subscription a browser on one of the owner's sites handed in. */
export async function savePushSubscription(input: { visitorId: unknown; url: unknown; subscription: unknown }): Promise<{ ok: boolean }> {
  const no = { ok: false };
  if (typeof input.visitorId !== "string" || !UUID.test(input.visitorId)) return no;
  if (typeof input.url !== "string" || !(await isOwnSite(input.url))) return no;
  const s = input.subscription as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null;
  if (!s || typeof s !== "object" || typeof s.endpoint !== "string" || s.endpoint.length > 1000) return no;
  let host: string;
  try {
    const u = new URL(s.endpoint);
    if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return no;
    host = u.hostname.toLowerCase();
  } catch {
    return no;
  }
  if (!PUSH_HOSTS.some((r) => r.test(host))) return no;
  const p256dh = s.keys?.p256dh;
  const auth = s.keys?.auth;
  if (typeof p256dh !== "string" || !/^[A-Za-z0-9_-]{80,100}$/.test(p256dh) || typeof auth !== "string" || !/^[A-Za-z0-9_-]{16,40}$/.test(auth)) return no;

  const visitorId = input.visitorId.toLowerCase();
  await db.insert(visitors).values({ id: visitorId }).onConflictDoUpdate({ target: visitors.id, set: { lastSeenAt: new Date() } });
  await db.insert(pushSubscriptions).values({ endpoint: s.endpoint, p256dh, auth, visitorId }).onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: { p256dh, auth, visitorId } });
  // One browser has one subscription. A few are kept for a cookie shared by browser profiles, never an endless list.
  const mine = await db.select({ id: pushSubscriptions.id }).from(pushSubscriptions).where(eq(pushSubscriptions.visitorId, visitorId)).orderBy(desc(pushSubscriptions.createdAt), desc(pushSubscriptions.id));
  if (mine.length > MAX_PER_VISITOR) await db.delete(pushSubscriptions).where(inArray(pushSubscriptions.id, mine.slice(MAX_PER_VISITOR).map((m) => m.id)));
  return { ok: true };
}

async function viaPushService(job: PushJob): Promise<PushResult> {
  const keys = await vapid();
  try {
    await sendNotification({ endpoint: job.endpoint, keys: job.keys }, JSON.stringify(job.payload), {
      vapidDetails: { subject: env.APP_URL, publicKey: keys.publicKey, privateKey: keys.privateKey },
      TTL: 86400,
      timeout: 10_000,
    });
    return { ok: true };
  } catch (e) {
    const status = (e as { statusCode?: number }).statusCode;
    return { ok: false, gone: status === 404 || status === 410, error: status ? `The push service answered ${status}.` : e instanceof Error ? e.message.slice(0, 200) : m("Could not reach the push service.") };
  }
}

let sender: Sender = viaPushService;
/** Tests put their own sender here. null puts the real one back. */
export function setPushSender(s: Sender | null) {
  sender = s ?? viaPushService;
}

/** How many browsers agreed to notifications, and how many of them belong to a known contact. */
export async function pushCounts(): Promise<{ browsers: number; known: number }> {
  const [r] = await db
    .select({ browsers: sql<number>`count(*)::int`, known: sql<number>`count(${visitors.contactId})::int` })
    .from(pushSubscriptions)
    .innerJoin(visitors, eq(visitors.id, pushSubscriptions.visitorId));
  return r ?? { browsers: 0, known: 0 };
}

/** How many browsers of this contact agreed to notifications. */
export async function contactBrowsers(contactId: string): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(pushSubscriptions).innerJoin(visitors, eq(visitors.id, pushSubscriptions.visitorId)).where(eq(visitors.contactId, contactId));
  return r?.n ?? 0;
}

/** Sends one notification to every browser of this contact that agreed. A person without such a browser is skipped. */
export async function sendPushTo(input: { runId: string; stepId: string; contactId: string; title: string; text: string; url: string }): Promise<Delivery> {
  const subs = await db
    .select({ id: pushSubscriptions.id, endpoint: pushSubscriptions.endpoint, p256dh: pushSubscriptions.p256dh, auth: pushSubscriptions.auth })
    .from(pushSubscriptions)
    .innerJoin(visitors, eq(visitors.id, pushSubscriptions.visitorId))
    .where(eq(visitors.contactId, input.contactId))
    .limit(20);
  if (!subs.length) return "skipped";
  const [mine] = await db
    .insert(messages)
    .values({ runId: input.runId, stepId: input.stepId, contactId: input.contactId, channel: "push", to: subs.length === 1 ? "1 browser" : `${subs.length} browsers`, body: `${input.title}\n${input.text}` })
    .onConflictDoNothing()
    .returning({ id: messages.id });
  if (!mine) return "sent"; // tried before: never a second time
  let reached = 0;
  let error: string | undefined;
  for (const s of subs) {
    const r = await sender({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth }, payload: { title: input.title, text: input.text, url: input.url } }).catch((e): PushResult => ({ ok: false, error: e instanceof Error ? e.message.slice(0, 200) : m("Sending failed.") }));
    if (r.ok) reached++;
    else {
      error = r.error ?? error;
      if (r.gone) await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, s.id)); // the person switched notifications off
    }
  }
  await db.update(messages).set(reached ? { status: "sent" } : { status: "failed", error: error ?? m("No browser could be reached.") }).where(eq(messages.id, mine.id));
  return "sent";
}
