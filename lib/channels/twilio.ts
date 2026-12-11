import { createHmac, timingSafeEqual } from "node:crypto";
import { publicUrl } from "@/lib/workspace/context";
import type { TextChannel } from "./consent";
import { m } from "@/lib/i18n/translate";

export type TextResult = { ok: true; id: string } | { ok: false; error: string; code?: number; status?: number };
export const twilioHookUrl = () => publicUrl("/api/webhooks/twilio");
/** Twilio's code for "this person replied STOP". */
export const STOPPED = 21610;

/** Sends one SMS or WhatsApp message through the owner's Twilio account. */
export async function sendText(creds: { accountSid: string; authToken: string; smsFrom: string; whatsappFrom: string }, channel: TextChannel, to: string, body: string): Promise<TextResult> {
  const base = process.env.TWILIO_API_BASE ?? "https://api.twilio.com";
  const prefix = channel === "whatsapp" ? "whatsapp:" : "";
  const form = new URLSearchParams({ To: prefix + to, From: prefix + (channel === "whatsapp" ? creds.whatsappFrom : creds.smsFrom), Body: body.slice(0, 1600), StatusCallback: await twilioHookUrl() });
  let res: Response;
  try {
    res = await fetch(`${base}/2010-04-01/Accounts/${encodeURIComponent(creds.accountSid)}/Messages.json`, {
      method: "POST",
      headers: { authorization: `Basic ${Buffer.from(`${creds.accountSid}:${creds.authToken}`).toString("base64")}`, "content-type": "application/x-www-form-urlencoded" },
      body: form,
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    return { ok: false, error: m("Could not reach Twilio.") };
  }
  const data = (await res.json().catch(() => ({}))) as { sid?: string; code?: number; message?: string };
  if (res.ok && data.sid) return { ok: true, id: data.sid };
  if (res.status === 401) return { ok: false, error: m("Twilio refused the Account SID or auth token.") };
  return { ok: false, error: String(data.message ?? `Twilio answered with an error (${res.status}).`).slice(0, 300), code: data.code, status: res.status };
}

/**
 * Twilio signs each call: base64 HMAC-SHA1 of the address followed by every field name and value, sorted by name.
 * `url` is the address the call came to (receivedUrl), which is the one Twilio signed.
 */
export function verifyTwilio(params: Record<string, string>, signature: string | null, authToken: string, url: string): boolean {
  if (!signature) return false;
  const data = Object.keys(params).sort().reduce((acc, k) => acc + k + params[k], url);
  const want = Buffer.from(createHmac("sha1", authToken).update(data).digest("base64"));
  const given = Buffer.from(signature.trim());
  return given.length === want.length && timingSafeEqual(given, want);
}
