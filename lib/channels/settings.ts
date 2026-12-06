import { eq } from "drizzle-orm";
import { db } from "@/db";
import { settings } from "@/db/schema";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { normalizePhone, type TextChannel } from "./consent";
import { sendText } from "./twilio";

export async function readSetting<T>(key: string): Promise<T | null> {
  const [r] = await db.select().from(settings).where(eq(settings.key, key));
  return (r?.value as T) ?? null;
}
export async function writeSetting(key: string, value: Record<string, unknown>): Promise<void> {
  await db.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value } });
}

type Stored = { accountSid: string; token: string; smsFrom: string; whatsappFrom: string };
export type TextSettings = { accountSid: string; smsFrom: string; whatsappFrom: string };

/** What the screens may see: never the token. */
export async function getTextSettings(): Promise<TextSettings | null> {
  const s = await readSetting<Stored>("twilio");
  return s ? { accountSid: s.accountSid, smsFrom: s.smsFrom, whatsappFrom: s.whatsappFrom } : null;
}
/** For sending only. */
export async function textCredentials(): Promise<(TextSettings & { authToken: string }) | null> {
  const s = await readSetting<Stored>("twilio");
  return s ? { accountSid: s.accountSid, smsFrom: s.smsFrom, whatsappFrom: s.whatsappFrom, authToken: decryptSecret(s.token) } : null;
}

/** Saves the Twilio account. An empty token keeps the saved one. */
export async function saveTextSettings(input: { accountSid: string; authToken: string; smsFrom: string; whatsappFrom: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  const accountSid = String(input.accountSid ?? "").trim();
  if (!/^AC[0-9a-zA-Z]{20,40}$/.test(accountSid)) return { ok: false, error: "Enter the Account SID from your Twilio console. It starts with AC." };
  const from = (raw: string, what: string) => {
    if (!String(raw ?? "").trim()) return { ok: true as const, value: "" };
    const p = normalizePhone(raw);
    return p ? { ok: true as const, value: p } : { ok: false as const, error: `Enter the ${what} sender number with its country code, for example +15005550006.` };
  };
  const sms = from(input.smsFrom, "SMS");
  if (!sms.ok) return sms;
  const wa = from(input.whatsappFrom, "WhatsApp");
  if (!wa.ok) return wa;
  const before = await readSetting<Stored>("twilio");
  const plain = String(input.authToken ?? "").trim();
  if (!plain && !before) return { ok: false, error: "Enter the auth token." };
  await writeSetting("twilio", { accountSid, token: plain ? encryptSecret(plain) : before!.token, smsFrom: sms.value, whatsappFrom: wa.value });
  return { ok: true };
}

export async function removeTextSettings(): Promise<void> {
  await db.delete(settings).where(eq(settings.key, "twilio"));
}

/** One message to a number the owner typed, to prove the account works. */
export async function sendTestText(channel: TextChannel, to: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const creds = await textCredentials();
  if (!creds) return { ok: false, error: "Connect Twilio first." };
  const phone = normalizePhone(to);
  if (!phone) return { ok: false, error: "Enter the number with its country code, for example +353 86 123 4567." };
  if (!(channel === "sms" ? creds.smsFrom : creds.whatsappFrom)) return { ok: false, error: channel === "sms" ? "Enter an SMS sender number first." : "Enter a WhatsApp sender number first." };
  const r = await sendText(creds, channel, phone, "This is a test message from Inboxmill.");
  return r.ok ? { ok: true } : { ok: false, error: r.error };
}

/** Texts and pushes wait between 21:00 and 08:00 in this time zone. */
export async function quietZone(): Promise<string> {
  return (await readSetting<{ timeZone: string }>("quiet"))?.timeZone ?? "UTC";
}
export async function setQuietZone(timeZone: string): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    new Intl.DateTimeFormat("en", { timeZone }).format();
  } catch {
    return { ok: false, error: "That is not a time zone." };
  }
  await writeSetting("quiet", { timeZone });
  return { ok: true };
}

/** Null when a message may go out now; otherwise the next 08:00 in the zone. */
export function quietUntil(now: Date, timeZone: string): Date | null {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(now).map((p) => [p.type, p.value]));
  const hour = Number(parts.hour);
  if (hour >= 8 && hour < 21) return null;
  const localAsUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), hour, Number(parts.minute), Number(parts.second));
  const offset = localAsUtc - Math.floor(now.getTime() / 1000) * 1000;
  const eight = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) + (hour >= 21 ? 1 : 0), 8, 0, 0);
  return new Date(eight - offset);
}
