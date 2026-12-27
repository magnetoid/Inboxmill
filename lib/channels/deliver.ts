import { eq, sql } from "drizzle-orm";
import { customerLocale } from "@/lib/i18n/server";
import { db } from "@/db";
import { contacts, messages } from "@/db/schema";
import { applyMerge, usesProduct } from "@/lib/email/merge";
import { accountFor } from "@/lib/hub/session";
import { asksForReview, usesOrder } from "@/lib/email/order";
import { productFinder } from "@/lib/shop/personal";
import type { Step } from "@/lib/flows/types";
import { withdrawByPhone } from "./consent";
import { quietUntil, quietZone, textCredentials } from "./settings";
import { sendText, STOPPED } from "./twilio";
import { sendPushTo } from "./push";

export type ChannelStep = Extract<Step, { type: "sms" | "whatsapp" | "push" }>;
export type Delivery = "sent" | "skipped" | { waitUntil: Date };

/** Whose words go into a text: the contact with the product and the order it is about, read only when the words ask for them. */
export async function personFor(c: typeof contacts.$inferSelect, entryKey: string, words: string[], now: Date) {
  const who = { contactId: c.id, entryKey };
  const finder = productFinder(now, await customerLocale());
  return { email: c.email, firstName: c.firstName, lastName: c.lastName, fields: (c.fields ?? {}) as Record<string, string>, product: usesProduct(...words) ? await finder.subject(who) : null, order: usesOrder(...words) ? await finder.order(who) : null, account: await accountFor(c.id, ...words) };
}

/**
 * Sends one SMS, WhatsApp or push step of a flow to one person. Consent is looked at now, not when they entered.
 * The message is written down before the provider is called, so the same step can never reach a person twice.
 */
export async function deliverStep(input: { runId: string; contactId: string; step: ChannelStep; now: Date; /** What brought the person into the flow. */ entryKey?: string; /** About an order, not advertising. */ transactional?: boolean }): Promise<Delivery> {
  const { step } = input;
  const [c] = await db.select().from(contacts).where(eq(contacts.id, input.contactId));
  if (!c) return "skipped";
  // A spam complaint ends every channel, and someone who has not confirmed their signup is not a contact yet.
  if (c.status === "complained" || c.status === "pending") return "skipped";
  const person = await personFor(c, input.entryKey ?? "", [step.text, step.type === "push" ? step.title : ""], input.now);
  // Everything in the order has been reviewed since: there is nothing to ask.
  if (input.entryKey?.startsWith("order:") && asksForReview(step.text) && !person.order?.toReview.length) return "skipped";

  if (step.type === "push") {
    // A notification has no consent switch of its own in Inboxmill, so it follows the email status, unless it is about their order.
    if (c.status !== "subscribed" && !input.transactional) return "skipped";
    const wait = quietUntil(input.now, await quietZone());
    if (wait) return { waitUntil: wait };
    return sendPushTo({ runId: input.runId, stepId: step.id, contactId: c.id, title: applyMerge(step.title, person, "none"), text: applyMerge(step.text, person, "none"), url: step.url });
  }

  const agreed = step.type === "sms" ? c.smsConsentAt : c.whatsappConsentAt;
  if (!c.phone || !agreed) return "skipped";
  const creds = await textCredentials();
  if (!creds || !(step.type === "sms" ? creds.smsFrom : creds.whatsappFrom)) return "skipped";
  const wait = quietUntil(input.now, await quietZone());
  if (wait) return { waitUntil: wait };

  const body = applyMerge(step.text, person, "none");
  const [mine] = await db.insert(messages).values({ runId: input.runId, stepId: step.id, contactId: c.id, channel: step.type, to: c.phone, body }).onConflictDoNothing().returning({ id: messages.id });
  if (!mine) return "sent"; // tried before, by this or another worker: never a second time
  const r = await sendText(creds, step.type, c.phone, body);
  await db.update(messages).set(r.ok ? { status: "sent", providerId: r.id } : { status: "failed", error: sql`case when ${messages.contactId} is not null then ${r.error}::text end` }).where(eq(messages.id, mine.id));
  if (!r.ok && r.code === STOPPED) await withdrawByPhone(c.phone, step.type);
  return "sent";
}
