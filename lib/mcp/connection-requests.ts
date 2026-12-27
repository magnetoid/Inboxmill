// An agent may ask to change a connection that holds a key or a password: the mail provider,
// the Twilio account, the shop. Asking is all it can do. The values wait here, encrypted,
// until the owner approves the request in Settings; only then are they saved, through the
// same functions the Settings screens use. Agent access keys are never part of this.
import { and, count, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { agentKeys, connectionRequests } from "@/db/schema";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import type { Actor } from "@/lib/audit";
import { connect, describeValues, DIALOG_CONNECTORS, findConnector, schemaOf } from "@/lib/connectors/registry";
import { checkActiveProvider, saveProvider } from "@/lib/providers";
import { saveTextSettings } from "@/lib/channels/settings";
import { connectShop, getShop } from "@/lib/shop/connection";
import { shopConnector } from "@/lib/shop/connectors";

const OWN_PANEL = { mail_provider: "Mail provider", text_messages: "Text messages (Twilio)", shop: "Shop" };
/** The three with a panel of their own, then every service set up with the general dialog. */
export const REQUEST_KINDS = [...Object.keys(OWN_PANEL), ...DIALOG_CONNECTORS.map((c) => c.id)] as [string, ...string[]];
export const KIND_LABEL: Record<string, string> = { ...OWN_PANEL, ...Object.fromEntries(DIALOG_CONNECTORS.map((c) => [c.id, c.label])) };
export const MAX_WAITING = 3;

const from = {
  from_name: z.string().trim().min(1).max(100),
  from_email: z.string().trim().toLowerCase().email(),
  rate_per_second: z.number().int().min(1).max(1000).default(10),
};
const mail = z.discriminatedUnion("type", [
  z.object({ type: z.literal("smtp"), host: z.string().trim().min(1).max(255), port: z.number().int().min(1).max(65535), secure: z.boolean().default(false), user: z.string().trim().max(255).default(""), password: z.string().max(1000).default(""), ...from }),
  z.object({ type: z.literal("ses"), region: z.string().trim().regex(/^[a-z]{2}(-[a-z]+)+-\d$/), access_key_id: z.string().trim().min(16).max(128), secret_access_key: z.string().max(1000).default(""), configuration_set: z.string().trim().max(200).default(""), ...from }),
  z.object({ type: z.literal("postmark"), server_token: z.string().max(1000).default(""), message_stream: z.string().trim().max(100).default("broadcast"), ...from }),
  z.object({ type: z.literal("resend"), api_key: z.string().max(1000).default(""), ...from }),
  z.object({ type: z.literal("mailgun"), domain: z.string().trim().toLowerCase().min(3).max(253), region: z.enum(["us", "eu"]).default("us"), api_key: z.string().max(1000).default(""), ...from }),
  z.object({ type: z.literal("sendgrid"), api_key: z.string().max(1000).default(""), ...from }),
]);
const texts = z.object({
  account_sid: z.string().trim().regex(/^AC[0-9a-zA-Z]{20,40}$/, "The Account SID starts with AC."),
  auth_token: z.string().trim().max(1000).default(""),
  sms_sender: z.string().trim().max(40).default(""),
  whatsapp_sender: z.string().trim().max(40).default(""),
});
const shop = z.object({
  platform: z.enum(["woocommerce", "shopify", "vendure", "medusa", "payload"]).default("woocommerce"),
  address: z.string().trim().min(1).max(500),
  consumer_key: z.string().trim().max(500).default(""),
  consumer_secret: z.string().trim().min(1).max(500),
  storefront: z.string().trim().max(500).default(""),
});

type Payload = { kind: "mail_provider"; values: z.infer<typeof mail> } | { kind: "text_messages"; values: z.infer<typeof texts> } | { kind: "shop"; values: z.infer<typeof shop> } | { kind: "connector"; id: string; values: Record<string, string> };

export const VALUES_HELP =
  'For "mail_provider": {"type":"smtp","host","port","secure","user","password","from_name","from_email","rate_per_second"} or {"type":"ses","region","access_key_id","secret_access_key","configuration_set","from_name","from_email","rate_per_second"}, or {"type":"postmark","server_token","message_stream"}, {"type":"resend","api_key"}, {"type":"mailgun","domain","region":"us"|"eu","api_key"}, {"type":"sendgrid","api_key"}, each with "from_name","from_email","rate_per_second". ' +
  'For "text_messages": {"account_sid","auth_token","sms_sender","whatsapp_sender"} (numbers with country code). For "shop": {"platform":"woocommerce"|"shopify"|"vendure"|"medusa"|"payload","address","consumer_key","consumer_secret","storefront"}: for WooCommerce the consumer key and secret; for Shopify the client ID and client secret of the app; for Vendure (Admin API address) and Medusa (backend address) only consumer_secret, the API key, and optionally storefront, the website of the shop, for product links; for Payload (CMS with its ecommerce plugin; address of the website) consumer_secret, the API key of an admin, consumer_key, the slug of the collection the key belongs to ("users" when left out), and optionally storefront. ' +
  DIALOG_CONNECTORS.map((c) => `For "${c.id}": {${c.fields!.map((f) => `"${f.name}"`).join(",")}}. `).join("") +
  "An empty password, secret or token keeps the one already saved.";

export class RequestRefused extends Error {}

const start = (s: string, n = 6) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** What the owner reads before deciding. Never a password, secret or token. */
function summarize(p: Payload): string {
  if (p.kind === "mail_provider") {
    const v = p.values;
    const sender = `Sends as ${v.from_name} <${v.from_email}>, up to ${v.rate_per_second} emails a second.`;
    if (v.type === "smtp") return `SMTP server ${v.host}, port ${v.port}${v.secure ? ", secure connection" : ""}${v.user ? `, user ${v.user}` : ", no login"}. ${sender}${v.password ? "" : v.user ? " Keeps the saved password." : ""}`;
    if (v.type === "postmark") return `Postmark, message stream ${v.message_stream}. ${sender}${v.server_token ? "" : " Keeps the saved server token."}`;
    if (v.type === "mailgun") return `Mailgun, domain ${v.domain} (${v.region.toUpperCase()}). ${sender}${v.api_key ? "" : " Keeps the saved API key."}`;
    if (v.type === "resend" || v.type === "sendgrid") return `${v.type === "resend" ? "Resend" : "SendGrid"}. ${sender}${v.api_key ? "" : " Keeps the saved API key."}`;
    return `Amazon SES in ${v.region}, access key ID ${start(v.access_key_id, 8)}${v.configuration_set ? `, configuration set ${v.configuration_set}` : ""}. ${sender}${v.secret_access_key ? "" : " Keeps the saved secret key."}`;
  }
  if (p.kind === "text_messages") {
    const v = p.values;
    return `Twilio account ${start(v.account_sid, 8)}. SMS sender ${v.sms_sender || "none"}, WhatsApp sender ${v.whatsapp_sender || "none"}.${v.auth_token ? "" : " Keeps the saved auth token."}`;
  }
  if (p.kind === "connector") return describeValues(findConnector(p.id)!, p.values);
  const label = { woocommerce: "WooCommerce", shopify: "Shopify", vendure: "Vendure", medusa: "Medusa", payload: "Payload" }[p.values.platform ?? "woocommerce"];
  const key = p.values.consumer_key ? `, ${p.values.platform === "shopify" ? "client ID" : p.values.platform === "payload" ? "collection" : "consumer key"} ${start(p.values.consumer_key, 7)}` : "";
  return `${label} shop at ${p.values.address}${key}${p.values.storefront ? `, product links to ${p.values.storefront}` : ""}.`;
}

/** Checks the values and puts the request in the owner's queue. Throws RequestRefused with words for the agent. */
export async function createRequest(keyId: string, kind: string, raw: unknown): Promise<{ id: string; summary: string }> {
  const def = DIALOG_CONNECTORS.find((c) => c.id === kind);
  const schema = def ? schemaOf(def) : kind === "mail_provider" ? mail : kind === "text_messages" ? texts : shop;
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new RequestRefused(`Those values are not accepted: ${parsed.error.issues.map((i) => `${i.path.join(".") || "values"}: ${i.message}`).join("; ").slice(0, 400)}`);
  const payload = (def ? { kind: "connector", id: def.id, values: parsed.data } : { kind, values: parsed.data }) as Payload;
  if (payload.kind === "shop") {
    const n = shopConnector(payload.values.platform).normalizeUrl(payload.values.address);
    if (!n.ok) throw new RequestRefused(n.error);
    payload.values.address = n.url;
  }
  const [{ n }] = await db.select({ n: count() }).from(connectionRequests).where(and(eq(connectionRequests.keyId, keyId), eq(connectionRequests.status, "pending")));
  if (n >= MAX_WAITING) throw new RequestRefused(`${MAX_WAITING} requests from this key are already waiting for the owner. Withdraw one, or wait for the owner to decide.`);
  const summary = summarize(payload);
  const [row] = await db.insert(connectionRequests).values({ kind, summary, payload: encryptSecret(JSON.stringify(payload)), keyId }).returning({ id: connectionRequests.id });
  return { id: row.id, summary };
}

export type RequestRow = { id: string; kind: string; summary: string; keyName: string; status: "pending" | "approved" | "declined"; reason: string | null; error: string | null; warning: string | null; createdAt: Date; decidedAt: Date | null };

/** Newest first: everything waiting, plus the latest decided ones. Never the values themselves. */
export async function listRequests(opts: { keyId?: string } = {}): Promise<RequestRow[]> {
  const rows = await db
    .select({ r: connectionRequests, keyName: agentKeys.name })
    .from(connectionRequests)
    .innerJoin(agentKeys, eq(agentKeys.id, connectionRequests.keyId))
    .where(opts.keyId ? eq(connectionRequests.keyId, opts.keyId) : undefined)
    .orderBy(desc(connectionRequests.createdAt))
    .limit(50);
  const current = rows.some((x) => x.r.kind === "shop" && x.r.status === "pending") ? await getShop() : null;
  return rows.map(({ r, keyName }) => ({
    id: r.id,
    kind: r.kind,
    summary: r.summary,
    keyName,
    status: r.status as RequestRow["status"],
    reason: r.reason,
    error: r.error,
    warning: r.kind === "shop" && r.status === "pending" && current && !sameShop(r.payload, current) ? `This is a different shop from the one connected now (${current.url}). Approving removes the orders and products copied from that shop.` : null,
    createdAt: r.createdAt,
    decidedAt: r.decidedAt,
  }));
}

/** The shop a request names is the connected one: same software, same address as stored. */
function sameShop(payload: string, current: { kind: string; url: string }): boolean {
  try {
    const p = JSON.parse(decryptSecret(payload)) as Payload;
    return p.kind === "shop" && (p.values.platform ?? "woocommerce") === current.kind && p.values.address === current.url;
  } catch {
    return false;
  }
}

export async function waitingRequests(): Promise<number> {
  const [{ n }] = await db.select({ n: count() }).from(connectionRequests).where(eq(connectionRequests.status, "pending"));
  return n;
}

const GONE = "This request is no longer waiting.";

async function apply(p: Payload, actor: Actor): Promise<{ ok: true } | { ok: false; error: string }> {
  if (p.kind === "mail_provider") {
    const v = p.values;
    const sender = { fromName: v.from_name, fromEmail: v.from_email, ratePerSecond: v.rate_per_second };
    try {
      if (v.type === "smtp") await saveProvider({ kind: "smtp", host: v.host, port: v.port, secure: v.secure, user: v.user, password: v.password, ...sender });
      else if (v.type === "postmark") await saveProvider({ kind: "postmark", serverToken: v.server_token, messageStream: v.message_stream || "broadcast", ...sender });
      else if (v.type === "resend" || v.type === "sendgrid") await saveProvider({ kind: v.type, apiKey: v.api_key, ...sender });
      else if (v.type === "mailgun") await saveProvider({ kind: "mailgun", domain: v.domain, region: v.region, apiKey: v.api_key, ...sender });
      else await saveProvider({ kind: "ses", region: v.region, accessKeyId: v.access_key_id, secretAccessKey: v.secret_access_key, configurationSet: v.configuration_set, ...sender });
      return { ok: true };
    } catch (e) {
      // saveProvider only throws sentences written for the owner ("Enter the SMTP password.").
      return { ok: false, error: e instanceof Error && /^Enter /.test(e.message) ? "The request has no password or secret key, and none is saved for this kind of provider." : "Could not save the mail provider." };
    }
  }
  if (p.kind === "connector") return connect(p.id, p.values, actor);
  if (p.kind === "text_messages") return saveTextSettings({ accountSid: p.values.account_sid, authToken: p.values.auth_token, smsFrom: p.values.sms_sender, whatsappFrom: p.values.whatsapp_sender });
  return connectShop({ platform: p.values.platform ?? "woocommerce", url: p.values.address, key: p.values.consumer_key, secret: p.values.consumer_secret, storefront: p.values.storefront || undefined });
}

/**
 * The owner says yes: the values are saved the same way the Settings screens save them.
 * If saving fails, the request keeps waiting and carries the reason.
 */
export async function approveRequest(id: string, actor: Actor = { kind: "user" }): Promise<{ ok: true } | { ok: false; error: string }> {
  // Taken first, so two clicks cannot apply it twice.
  const [taken] = await db.update(connectionRequests).set({ status: "applying" }).where(and(eq(connectionRequests.id, id), eq(connectionRequests.status, "pending"))).returning();
  if (!taken) return { ok: false, error: GONE };
  let result: { ok: true } | { ok: false; error: string };
  try {
    result = await apply(JSON.parse(decryptSecret(taken.payload)) as Payload, actor);
  } catch (e) {
    console.error("[connection request] could not apply:", e instanceof Error ? e.name : "error");
    result = { ok: false, error: "Could not apply this request." };
  }
  if (result.ok) await db.update(connectionRequests).set({ status: "approved", payload: "", error: null, decidedAt: new Date() }).where(eq(connectionRequests.id, id));
  else await db.update(connectionRequests).set({ status: "pending", error: result.error }).where(eq(connectionRequests.id, id));
  return result;
}

/** After a yes to a mail provider: what it said against the details, or null. Apart from the approval, which must not hang on a slow server. */
export async function checkApproved(id: string): Promise<string | null> {
  const [r] = await db.select({ kind: connectionRequests.kind, status: connectionRequests.status }).from(connectionRequests).where(eq(connectionRequests.id, id));
  return r?.kind === "mail_provider" && r.status === "approved" ? checkActiveProvider() : null;
}

/** The owner says no, or the agent takes it back (`keyId` set). The stored values are dropped. */
export async function declineRequest(id: string, reason = "", opts: { keyId?: string } = {}): Promise<boolean> {
  const rows = await db
    .update(connectionRequests)
    .set({ status: "declined", payload: "", reason: reason.trim().slice(0, 500) || null, decidedAt: new Date() })
    .where(and(eq(connectionRequests.id, id), eq(connectionRequests.status, "pending"), opts.keyId ? eq(connectionRequests.keyId, opts.keyId) : undefined))
    .returning({ id: connectionRequests.id });
  return rows.length > 0;
}
