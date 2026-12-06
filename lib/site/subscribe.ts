import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { contacts } from "@/db/schema";
import { signToken, verifyToken } from "@/lib/crypto";
import { env } from "@/lib/env";
import { escapeHtml } from "@/lib/email/merge";
import { INVALID_EMAIL, normalizeEmail, upsertContact } from "@/lib/contacts/service";
import { removeSuppression } from "@/lib/contacts/suppression";
import { getActiveProvider } from "@/lib/providers";
import { identify, recordEvent } from "./events";
import { getForm } from "./forms";

const NOT_AVAILABLE = "This form is not available.";
const RESEND_AFTER_MS = 10 * 60_000;
const CONFIRMS_PER_HOUR = 300;

const g = globalThis as unknown as { __inboxmillConfirms?: number[] };
const sentTimes = (): number[] => (g.__inboxmillConfirms ??= []);
/** For tests: forget the hourly count, or pretend this many were just sent. */
export function resetSignupLimits(alreadySent = 0) {
  g.__inboxmillConfirms = Array.from({ length: alreadySent }, () => Date.now());
}
/** A public form can be fed any address. This cap keeps it from being used to flood strangers with mail. */
function mayMail(now = Date.now()): boolean {
  const recent = sentTimes().filter((t) => now - t < 3_600_000);
  g.__inboxmillConfirms = recent;
  if (recent.length >= CONFIRMS_PER_HOUR) return false;
  recent.push(now);
  return true;
}

async function sendConfirm(contact: { id: string; email: string; confirmSentAt: Date | null }): Promise<void> {
  if (contact.confirmSentAt && Date.now() - contact.confirmSentAt.getTime() < RESEND_AFTER_MS) return;
  const active = await getActiveProvider();
  if (!active || !mayMail()) return;
  const link = `${env.APP_URL}/c/${signToken({ k: "s", s: contact.id })}`;
  const shop = active.fromName;
  const html =
    `<!doctype html><html><body style="margin:0;padding:32px 16px;background:#f3f5f8;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;color:#14213d">` +
    `<div style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:16px;padding:32px">` +
    `<h1 style="margin:0 0 12px;font-size:20px">Confirm your subscription</h1>` +
    `<p style="margin:0 0 20px;font-size:15px;line-height:1.5">You asked to get email from ${escapeHtml(shop)}. Press the button to confirm. If this was not you, ignore this email and you will hear nothing more.</p>` +
    `<a href="${link}" style="display:inline-block;background:#1f44d6;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 20px;border-radius:10px">Yes, subscribe me</a>` +
    `</div></body></html>`;
  const text = `You asked to get email from ${shop}. Open this link to confirm:\n${link}\n\nIf this was not you, ignore this email and you will hear nothing more.`;
  const r = await active.provider.send({ to: contact.email, subject: `Confirm your subscription to ${shop}`, html, text, headers: {} });
  if (r.ok) await db.update(contacts).set({ confirmSentAt: new Date() }).where(eq(contacts.id, contact.id));
  else console.error("[site] confirmation email was not accepted for contact", contact.id);
}

/**
 * A signup from a form on the shop's website. The answer is the same whoever the address belongs to,
 * so the form cannot be used to find out who is a contact.
 */
export async function subscribe(input: { formId: string; email: string; firstName?: string; visitorId?: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  const email = normalizeEmail(input.email);
  if (!email) return { ok: false, error: INVALID_EMAIL };
  const form = /^[0-9a-f-]{36}$/i.test(input.formId) ? await getForm(input.formId) : null;
  if (!form || form.status !== "live") return { ok: false, error: NOT_AVAILABLE };

  const [before] = await db.select().from(contacts).where(eq(contacts.email, email));
  const firstName = input.firstName?.trim().slice(0, 200) || undefined;
  let contact = before;
  if (!before) {
    contact = (await upsertContact({ email, firstName, tags: form.tags, source: `Form: ${form.name}`, pending: form.confirm })).contact;
  } else if (before.status === "subscribed" || before.status === "pending") {
    // Tags only: a stranger typing someone's address must not be able to rename them.
    await upsertContact({ email, tags: form.tags });
  }
  // Only the person can bring an unsubscribed address back, by confirming from their own inbox.
  if (form.confirm && (contact.status === "pending" || contact.status === "unsubscribed")) await sendConfirm(contact);

  if (input.visitorId) {
    const tracked = await recordEvent({ visitorId: input.visitorId, kind: "form_submit", url: env.APP_URL, formId: form.id });
    // A visitor is joined to the contact only when the signup itself made or confirmed them, not for an address that merely exists.
    if (tracked && !before) await identify(input.visitorId, contact.id);
  }
  return { ok: true };
}

/** The link in the confirmation email. Subscribes someone who is waiting, or brings back someone who unsubscribed. */
export async function confirmSignup(token: string): Promise<{ ok: boolean }> {
  const t = verifyToken(token);
  if (t?.k !== "s") return { ok: false };
  const [c] = await db.select().from(contacts).where(eq(contacts.id, t.s));
  if (!c) return { ok: false };
  if (c.status === "subscribed") return { ok: true };
  if (c.status !== "pending" && c.status !== "unsubscribed") return { ok: false };
  // The link is good only for a confirmation that was asked for: an old link cannot undo a later unsubscribe.
  if (!c.confirmSentAt || (c.statusChangedAt && c.statusChangedAt > c.confirmSentAt)) return { ok: false };
  if (c.status === "unsubscribed") await removeSuppression(c.email);
  await db
    .update(contacts)
    .set({ status: "subscribed", statusChangedAt: new Date() })
    .where(and(eq(contacts.id, c.id), inArray(contacts.status, ["pending", "unsubscribed"])));
  return { ok: true };
}
