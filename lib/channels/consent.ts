import { eq } from "drizzle-orm";
import { db } from "@/db";
import { contacts } from "@/db/schema";
import { m } from "@/lib/i18n/translate";

/**
 * May an email about the person's own order go there? Not being subscribed does not stop it: there is nothing to sell in it.
 * An address that does not work, or whose owner reported spam, does.
 */
export const mayGetOrderEmail = (status: string, suppressed: string | undefined) => ["subscribed", "unsubscribed", "pending"].includes(status) && (!suppressed || suppressed === "unsubscribed");

export type TextChannel = "sms" | "whatsapp";
const column = { sms: "smsConsentAt", whatsapp: "whatsappConsentAt" } as const;

/** A full international number such as +353861234567, or null. Spaces, dashes and brackets are dropped; 00 becomes +. */
export function normalizePhone(raw: string): string | null {
  const s = String(raw ?? "").replace(/[\s().-]/g, "").replace(/^00/, "+");
  return /^\+[1-9]\d{7,14}$/.test(s) ? s : null;
}

/** Sets or clears the phone number. A different number is a different phone: consent given for the old one does not carry over. */
export async function setPhone(contactId: string, raw: string): Promise<{ ok: true; phone: string | null } | { ok: false; error: string }> {
  const [c] = await db.select({ phone: contacts.phone }).from(contacts).where(eq(contacts.id, contactId));
  if (!c) return { ok: false, error: m("Contact not found.") };
  if (!String(raw ?? "").trim()) {
    await db.update(contacts).set({ phone: null, smsConsentAt: null, whatsappConsentAt: null }).where(eq(contacts.id, contactId));
    return { ok: true, phone: null };
  }
  const phone = normalizePhone(raw);
  if (!phone) return { ok: false, error: m("Enter the number with its country code, for example +353 86 123 4567.") };
  if (phone !== c.phone) await db.update(contacts).set({ phone, smsConsentAt: null, whatsappConsentAt: null }).where(eq(contacts.id, contactId));
  return { ok: true, phone };
}

/** Records that the person agreed to this channel, or took it back. */
export async function setChannelConsent(contactId: string, channel: TextChannel, agreed: boolean): Promise<{ ok: true } | { ok: false; error: string }> {
  const [c] = await db.select({ phone: contacts.phone, sms: contacts.smsConsentAt, whatsapp: contacts.whatsappConsentAt }).from(contacts).where(eq(contacts.id, contactId));
  if (!c) return { ok: false, error: m("Contact not found.") };
  if (agreed && !c.phone) return { ok: false, error: m("Add a phone number first.") };
  // Agreeing again keeps the first date.
  if (agreed && c[channel]) return { ok: true };
  await db.update(contacts).set({ [column[channel]]: agreed ? new Date() : null }).where(eq(contacts.id, contactId));
  return { ok: true };
}

/** Everyone with this number took their consent for the channel back (they replied STOP). */
export async function withdrawByPhone(phone: string, channel: TextChannel): Promise<void> {
  await db.update(contacts).set({ [column[channel]]: null }).where(eq(contacts.phone, phone));
}
