// Bounce and complaint reports from the mail services reached over HTTPS. Each posts to an address
// that holds a token made from APP_SECRET: none of the four signs its reports in a way all can share,
// and the report is only believed when its message id and address match an email we sent.
import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "@/lib/env";
import { webhookUrl } from "@/lib/public-ref";
import { firstDelivery, getConnection, noteState } from "@/lib/connectors/store";
import { recordBounce } from "@/lib/campaigns/events";
import { bare } from "./mailgun";

export const HOOK_KINDS = ["postmark", "resend", "mailgun", "sendgrid"] as const;
export type HookKind = (typeof HOOK_KINDS)[number];

const token = (connector: string) => createHmac("sha256", env.APP_SECRET).update(`mail-webhook:${connector}`).digest("base64url").slice(0, 32);
export const mailHookUrl = (connector: HookKind) => webhookUrl(`mail/${connector}/${token(connector)}`);

/** One report: who, about which email, and what happened. `id` lets a repeat be told apart. */
export type Report = { id: string; email: string; messageId: string; kind: "bounce" | "complaint"; permanent: boolean; detail?: string };

type Any = Record<string, any>;
const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

/** Postmark's hard kinds of bounce, and anything it has stopped sending to. */
const POSTMARK_HARD = new Set(["HardBounce", "BadEmailAddress", "ManuallyDeactivated", "Blocked", "SpamNotification"]);

export function readReports(connector: HookKind, body: unknown, headers: Headers): Report[] {
  const b = (body ?? {}) as Any;
  if (connector === "postmark") {
    if (b.RecordType === "Bounce") return [{ id: `bounce:${str(b.ID)}`, email: str(b.Email), messageId: str(b.MessageID), kind: "bounce", permanent: b.Inactive === true || POSTMARK_HARD.has(str(b.Type)), detail: str(b.Description) }];
    if (b.RecordType === "SpamComplaint") return [{ id: `complaint:${str(b.ID)}`, email: str(b.Email), messageId: str(b.MessageID), kind: "complaint", permanent: true }];
    return [];
  }
  if (connector === "resend") {
    const d = (b.data ?? {}) as Any;
    const to: string[] = Array.isArray(d.to) ? d.to.map(str) : [str(d.to)];
    const id = headers.get("svix-id") ?? `${b.type}:${str(d.email_id)}`;
    if (b.type === "email.bounced") return to.map((email) => ({ id: `${id}:${email}`, email, messageId: str(d.email_id), kind: "bounce" as const, permanent: d.bounce?.type !== "Transient", detail: str(d.bounce?.message) }));
    if (b.type === "email.complained") return to.map((email) => ({ id: `${id}:${email}`, email, messageId: str(d.email_id), kind: "complaint" as const, permanent: true }));
    return [];
  }
  if (connector === "mailgun") {
    const e = (b["event-data"] ?? {}) as Any;
    const base = { id: str(e.id), email: str(e.recipient), messageId: bare(str(e.message?.headers?.["message-id"])) };
    if (e.event === "failed") return [{ ...base, kind: "bounce", permanent: e.severity === "permanent", detail: str(e["delivery-status"]?.description || e["delivery-status"]?.message) }];
    if (e.event === "complained") return [{ ...base, kind: "complaint", permanent: true }];
    return [];
  }
  // SendGrid posts a list.
  return (Array.isArray(body) ? (body as Any[]) : []).flatMap((e): Report[] => {
    const base = { id: str(e.sg_event_id), email: str(e.email), messageId: str(e.sg_message_id).split(".")[0] };
    if (e.event === "bounce") return [{ ...base, kind: "bounce", permanent: e.type !== "blocked", detail: str(e.reason) }];
    if (e.event === "dropped" && /bounced|invalid/i.test(str(e.reason))) return [{ ...base, kind: "bounce", permanent: true, detail: str(e.reason) }];
    if (e.event === "spamreport") return [{ ...base, kind: "complaint", permanent: true }];
    return [];
  });
}

/** Handles one delivery. False when the address is not ours or the service is not the one in use. */
export async function handleMailHook(connector: string, given: string, body: unknown, headers: Headers): Promise<boolean> {
  if (!(HOOK_KINDS as readonly string[]).includes(connector)) return false;
  const want = Buffer.from(token(connector));
  const got = Buffer.from(given);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return false;
  const active = await getConnection("mail");
  if (active?.connector !== connector) return false;
  for (const r of readReports(connector as HookKind, body, headers)) {
    if (!r.email || !r.messageId || !r.id) continue;
    if (!(await firstDelivery(connector, r.id))) continue;
    await recordBounce(r.email, r.messageId, r.kind, { permanent: r.permanent, detail: r.detail });
  }
  await noteState(active.id, { lastNotificationAt: new Date().toISOString() });
  return true;
}
