import { and, eq, isNotNull, notExists, sql } from "drizzle-orm";
import { db, type Tx } from "@/db";
import { contacts, textStops } from "@/db/schema";
import { keyedHash } from "@/lib/crypto";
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

/** Shown to whoever may not turn texts on again for a number that took its agreement back. */
export const TEXTS_STOPPED = m("This number took its agreement to texts back. Only the owner or an admin can tick this again.");

const hashOf = (phone: string) => keyedHash("phone", normalizePhone(phone) ?? phone);
const stopOf = (hash: string, channel: TextChannel) => and(eq(textStops.phoneHash, hash), eq(textStops.channel, channel));

/** One at a time for each number: a STOP and a yes at the same moment end as the one or the other, never as consent next to a STOP. */
const forNumber = <T>(phone: string, work: (tx: Tx, hash: string) => Promise<T>): Promise<T> =>
  db.transaction(async (tx) => {
    const hash = hashOf(phone);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`texts:${hash}`}, 0))`);
    return work(tx, hash);
  });

/** The stop is written first: whatever gives consent looks for it, and must not find a cleared contact and no reason. */
async function stopTexts(tx: Tx, hash: string, phone: string, channel: TextChannel): Promise<void> {
  await tx.insert(textStops).values({ phoneHash: hash, channel }).onConflictDoNothing();
  await tx.update(contacts).set({ [column[channel]]: null }).where(eq(contacts.phone, phone));
}

/** The channels this number took its agreement back for, whoever has the number now. */
export async function stoppedChannels(phone: string): Promise<TextChannel[]> {
  return (await db.select({ channel: textStops.channel }).from(textStops).where(eq(textStops.phoneHash, hashOf(phone)))).map((s) => s.channel as TextChannel);
}

/**
 * Records that the person agreed to this channel, or took it back. Taking it back holds for the number, so for everyone who has it.
 * A yes also ends an earlier STOP: only for the person themselves or the owner. Anyone else (an import, an agent) passes keepStop.
 */
export async function setChannelConsent(contactId: string, channel: TextChannel, agreed: boolean, opts: { keepStop?: boolean } = {}): Promise<{ ok: true } | { ok: false; error: string }> {
  const [c] = await db.select({ phone: contacts.phone }).from(contacts).where(eq(contacts.id, contactId));
  if (!c) return { ok: false, error: m("Contact not found.") };
  const { phone } = c;
  const at = contacts[column[channel]];
  if (!phone) {
    if (agreed) return { ok: false, error: m("Add a phone number first.") };
    await db.update(contacts).set({ [column[channel]]: null }).where(eq(contacts.id, contactId));
    return { ok: true };
  }
  return forNumber(phone, async (tx, hash) => {
    // Still with this number: the answer is about the number, not only the person.
    const theirs = and(eq(contacts.id, contactId), eq(contacts.phone, phone));
    if (!agreed) {
      // An unticked box of someone who never agreed takes nothing back.
      const [had] = await tx.select({ id: contacts.id }).from(contacts).where(and(theirs, isNotNull(at)));
      if (had) await stopTexts(tx, hash, phone, channel);
      return { ok: true };
    }
    const stop = stopOf(hash, channel);
    // Agreeing again keeps the first date.
    const [set] = await tx
      .update(contacts)
      .set({ [column[channel]]: sql`coalesce(${at}, now())` })
      .where(and(theirs, opts.keepStop ? notExists(tx.select({ one: sql`1` }).from(textStops).where(stop)) : undefined))
      .returning({ id: contacts.id });
    if (!set) return { ok: false, error: opts.keepStop ? TEXTS_STOPPED : m("Contact not found.") };
    if (!opts.keepStop) await tx.delete(textStops).where(stop);
    return { ok: true };
  });
}

/** Everyone with this number took their consent for the channel back (they replied STOP). Kept also when nobody here has the number. */
export async function withdrawByPhone(phone: string, channel: TextChannel): Promise<void> {
  if (!phone) return;
  await forNumber(phone, (tx, hash) => stopTexts(tx, hash, phone, channel));
}
