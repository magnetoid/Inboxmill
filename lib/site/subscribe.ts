import { randomBytes } from "node:crypto";
import { and, eq, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { contacts, contactTags, stockAlerts, tags, visitors } from "@/db/schema";
import { normalizePhone, setChannelConsent, setPhone } from "@/lib/channels/consent";
import { matchProduct } from "@/lib/shop/personal";
import { signToken, verifyToken } from "@/lib/crypto";
import { publicUrl } from "@/lib/workspace/context";
import { escapeHtml } from "@/lib/email/merge";
import { INVALID_EMAIL, normalizeEmail, upsertContact } from "@/lib/contacts/service";
import { removeSuppression } from "@/lib/contacts/suppression";
import { getActiveProvider } from "@/lib/providers";
import { emitContact } from "@/lib/events/emit";
import { enqueue, JOBS } from "@/lib/queue";
import { cleanProduct, identify, recordEvent, keepZone } from "./events";
import { enterFlows } from "@/lib/flows/enter";
import { getForm } from "./forms";

export const INVALID_PHONE = "Enter your number with its country code, for example +353 86 123 4567.";
const NOT_AVAILABLE = "This form is not available.";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A public form can be fed any address. These limits keep it from being used to flood strangers with mail. */
const CONFIRMS_PER_HOUR = 300;
const MAX_CONFIRMS = 3;
const GAP_MS = [0, 10 * 60_000, 24 * 3_600_000]; // before the first, second and third email to one address
const LINK_DAYS = 7;

async function sendConfirm(contact: { id: string; email: string }, nonce: string): Promise<void> {
  const active = await getActiveProvider();
  if (!active) return;
  const link = await publicUrl(`/c/${signToken({ k: "s", s: contact.id, l: nonce })}`);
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
  if (!r.ok) console.error("[site] confirmation email was not accepted for contact", contact.id);
}

/**
 * Sends the confirmation emails that signups asked for. Runs in the worker, never inside a visitor's request,
 * so how long a signup takes says nothing about the address. Returns how many were sent.
 */
export async function deliverConfirms(max = 100): Promise<number> {
  if (!(await getActiveProvider())) return 0;
  const waiting = await db
    .select()
    .from(contacts)
    .where(and(isNotNull(contacts.confirmWantedAt), inArray(contacts.status, ["pending", "unsubscribed"])))
    .orderBy(contacts.confirmWantedAt)
    .limit(max);
  let sent = 0;
  for (const c of waiting) {
    const since = c.confirmSentAt ? Date.now() - c.confirmSentAt.getTime() : Infinity;
    if (c.confirmSends >= MAX_CONFIRMS || since < GAP_MS[c.confirmSends]) {
      // This address had its share for now. The request is dropped, not kept for later.
      await db.update(contacts).set({ confirmWantedAt: null }).where(eq(contacts.id, c.id));
      continue;
    }
    const [{ n }] = (await db.execute<{ n: number }>(sql`select count(*)::int as n from contacts where confirm_sent_at > now() - interval '1 hour'`)).rows;
    if (n >= CONFIRMS_PER_HOUR) break; // the rest stay waiting and go out when the hour has room
    const nonce = randomBytes(9).toString("base64url");
    const claimed = await db
      .update(contacts)
      .set({ confirmWantedAt: null, confirmNonce: nonce, confirmSentAt: new Date(), confirmSends: c.confirmSends + 1 })
      .where(and(eq(contacts.id, c.id), isNotNull(contacts.confirmWantedAt)))
      .returning({ id: contacts.id });
    if (!claimed.length) continue; // another worker took it
    await sendConfirm(c, nonce);
    sent++;
  }
  return sent;
}

/** Removes people who signed up and never confirmed. Returns how many went. */
export async function prunePending(days = 30): Promise<number> {
  const r = await db.delete(contacts).where(and(eq(contacts.status, "pending"), lt(contacts.createdAt, new Date(Date.now() - days * 86_400_000))));
  return r.rowCount ?? 0;
}

/**
 * A signup from a form on the shop's website. The answer is the same whoever the address belongs to,
 * so the form cannot be used to find out who is a contact.
 */
export async function subscribe(input: { formId: string; email: string; firstName?: string; visitorId?: string; url?: string; phone?: string; /** The sold-out product of a back-in-stock form, as the page names it. */ product?: unknown; timeZone?: unknown }): Promise<{ ok: true } | { ok: false; error: string }> {
  const email = normalizeEmail(input.email);
  if (!email) return { ok: false, error: INVALID_EMAIL };
  const form = UUID.test(input.formId) ? await getForm(input.formId) : null;
  if (!form || form.status !== "live") return { ok: false, error: NOT_AVAILABLE };

  const phone = form.content.askPhone && input.phone?.trim() ? normalizePhone(input.phone) : null;
  if (form.content.askPhone && input.phone?.trim() && !phone) return { ok: false, error: INVALID_PHONE };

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
  if (form.confirm && (contact.status === "pending" || contact.status === "unsubscribed")) {
    await db.update(contacts).set({ confirmWantedAt: new Date() }).where(eq(contacts.id, contact.id));
    // The worker sends it. If the queue is down, the worker's own minute round still finds it.
    await enqueue(JOBS.siteConfirm, {}).catch(() => {});
  }

  // A number is taken only from someone new, or from a browser that is already known to be this person:
  // whoever merely types an address must not be able to send its texts elsewhere. The answer says nothing of this.
  const theirs = !before || (await isTheirs(input.visitorId, contact.id));
  if (theirs) await keepZone(contact.id, input.timeZone);
  if (phone && theirs) {
    const saved = await setPhone(contact.id, phone);
    if (saved.ok) for (const channel of form.content.phoneChannels ?? []) await setChannelConsent(contact.id, channel, true);
  }
  if (form.kind === "stock") {
    const productId = await matchProduct(cleanProduct(input.product));
    if (productId) {
      // Anyone can type anyone's address. A browser we do not know to be theirs can leave only a few open requests on it.
      const most = theirs ? MAX_ALERTS : MAX_STRANGER_ALERTS;
      const open = await db.$count(stockAlerts, and(eq(stockAlerts.contactId, contact.id), isNull(stockAlerts.notifiedAt)));
      if (open < most) await db.insert(stockAlerts).values({ contactId: contact.id, productId }).onConflictDoNothing();
    }
  }

  if (input.visitorId) {
    const tracked = await recordEvent({ visitorId: input.visitorId, kind: "form_submit", url: input.url ?? "", formId: form.id });
    // A visitor is joined to the contact only when the signup itself made or confirmed them, not for an address that merely exists.
    if (tracked && !before) await identify(input.visitorId, contact.id);
  }
  await emitContact("form.submitted", contact.id, { form: { id: form.id, name: form.name }, new_contact: !before, must_confirm: form.confirm && (contact.status === "pending" || contact.status === "unsubscribed") });
  return { ok: true };
}

const MAX_ALERTS = 50;
const MAX_STRANGER_ALERTS = 5;

async function isTheirs(visitorId: string | undefined, contactId: string): Promise<boolean> {
  if (!visitorId || !UUID.test(visitorId)) return false;
  const [v] = await db.select({ contactId: visitors.contactId }).from(visitors).where(eq(visitors.id, visitorId));
  return v?.contactId === contactId;
}

/** The link in the confirmation email. Subscribes someone who is waiting, or brings back someone who unsubscribed. */
export async function confirmSignup(token: string): Promise<{ ok: boolean }> {
  const t = verifyToken(token);
  if (t?.k !== "s") return { ok: false };
  const [c] = await db.select().from(contacts).where(eq(contacts.id, t.s));
  if (!c) return { ok: false };
  if (c.status === "subscribed") return { ok: true };
  if (c.status !== "pending" && c.status !== "unsubscribed") return { ok: false };
  // Only the newest email's link counts, for seven days, and never across a later unsubscribe.
  if (!c.confirmNonce || t.l !== c.confirmNonce) return { ok: false };
  if (!c.confirmSentAt || Date.now() - c.confirmSentAt.getTime() > LINK_DAYS * 86_400_000) return { ok: false };
  if (c.statusChangedAt && c.statusChangedAt > c.confirmSentAt) return { ok: false };
  if (c.status === "unsubscribed") await removeSuppression(c.email);
  const changed = await db
    .update(contacts)
    .set({ status: "subscribed", statusChangedAt: new Date(), confirmNonce: null, confirmWantedAt: null, confirmSends: 0 })
    .where(and(eq(contacts.id, c.id), inArray(contacts.status, ["pending", "unsubscribed"])))
    .returning({ id: contacts.id });
  if (changed.length) {
    await emitContact("contact.subscribed", c.id, { how: "confirmed" });
    await enterFlows({ type: "subscribed" }, c.id);
    // Tags the signup form gave them start their flows now that the person is real.
    const mine = await db.select({ name: tags.name }).from(contactTags).innerJoin(tags, eq(tags.id, contactTags.tagId)).where(eq(contactTags.contactId, c.id));
    for (const t of mine) await enterFlows({ type: "tag_added", tag: t.name }, c.id);
  }
  return { ok: true };
}
