import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { and, eq, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { contacts, contactTags, formPrizes, stockAlerts, tags, visitors, type FormContent, type FormQuiz } from "@/db/schema";
import type { FormSide } from "./form-content";
import { normalizePhone, setChannelConsent, setPhone } from "@/lib/channels/consent";
import { matchProduct, productFinder } from "@/lib/shop/personal";
import { signToken, verifyToken } from "@/lib/crypto";
import { publicUrl } from "@/lib/workspace/context";
import { escapeHtml } from "@/lib/email/merge";
import { normalizeEmail, upsertContact } from "@/lib/contacts/service";
import { customerT } from "@/lib/i18n/server";
import { m } from "@/lib/i18n/translate";
import { removeSuppression } from "@/lib/contacts/suppression";
import { getActiveProvider } from "@/lib/providers";
import { emitContact } from "@/lib/events/emit";
import { enqueue, JOBS } from "@/lib/queue";
import { cleanProduct, identify, provenBySignup, recordEvent, keepZone } from "./events";
import { countSignup } from "@/lib/pages/service";
import { enterFlows } from "@/lib/flows/enter";
import { getForm } from "./forms";

export const INVALID_PHONE = m("Enter your number with its country code, for example +353 86 123 4567.");
const INVALID_EMAIL = m("Enter a valid email address.");
const NOT_AVAILABLE = m("This form is not available.");
const TOO_LATE = m("That took too long. Reload the page to sign up again.");
/** The visitor reads the error in the form on the shop's site: in the customer language. */
const failure = async (english: string): Promise<{ ok: false; error: string }> => ({ ok: false, error: (await customerT())(english) });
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
  const t = await customerT();
  const html =
    `<!doctype html><html lang="${t.locale}"><body style="margin:0;padding:32px 16px;background:#f3f5f8;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;color:#14213d">` +
    `<div style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:16px;padding:32px">` +
    `<h1 style="margin:0 0 12px;font-size:20px">${escapeHtml(t("Confirm your subscription"))}</h1>` +
    `<p style="margin:0 0 20px;font-size:15px;line-height:1.5">${escapeHtml(t("You asked to get email from {shop}. Press the button to confirm. If this was not you, ignore this email and you will hear nothing more.", { shop }))}</p>` +
    `<a href="${link}" style="display:inline-block;background:#1f44d6;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 20px;border-radius:10px">${escapeHtml(t("Yes, subscribe me"))}</a>` +
    `</div></body></html>`;
  const text = `${t("You asked to get email from {shop}. Open this link to confirm:", { shop })}\n${link}\n\n${t("If this was not you, ignore this email and you will hear nothing more.")}`;
  const r = await active.provider.send({ to: contact.email, subject: t("Confirm your subscription to {shop}", { shop }), html, text, headers: {} });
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

export type Prize = { index: number; label: string; code: string | null };
/** What a quiz leads to. */
export type Pick = { name: string; price: string; image: string | null; url: string };
export type SignupResult = { ok: true; prize?: Prize; picks?: Pick[]; ticket?: string } | { ok: false; error: string };

/**
 * A signup from a form on the shop's website. The answer is the same whoever the address belongs to,
 * so the form cannot be used to find out who is a contact.
 */
export async function subscribe(input: { formId: string; email: string; firstName?: string; visitorId?: string; url?: string; phone?: string; /** The sold-out product of a back-in-stock form, as the page names it. */ product?: unknown; timeZone?: unknown; /** Which version of a form under an A/B test was filled in. */ side?: unknown; /** Answers to a quiz: which option of each question, by its key. */ answers?: unknown }): Promise<SignupResult> {
  const email = normalizeEmail(input.email);
  if (!email) return failure(INVALID_EMAIL);
  const form = UUID.test(input.formId) ? await getForm(input.formId) : null;
  if (!form || form.status !== "live") return failure(NOT_AVAILABLE);

  const side: FormSide = input.side === "b" && form.contentB ? "b" : "a";
  const content = side === "b" ? form.contentB! : form.content;
  const phone = content.askPhone && input.phone?.trim() ? normalizePhone(input.phone) : null;
  if (content.askPhone && input.phone?.trim() && !phone) return failure(INVALID_PHONE);

  const [known] = await db.select().from(contacts).where(eq(contacts.email, email));
  // A buyer who only got messages about their order signs up like anyone new.
  const before = known?.customerOnly ? undefined : known;
  const browser = known ? await browserOf(input.visitorId, known.id) : null;
  // Known only by a link in an email, and emails get forwarded: it may add a phone number where there is none and agree to texts for the one that is there, but change no number and no name.
  const byLink = browser === "link";
  const firstName = (!byLink && input.firstName?.trim().slice(0, 200)) || undefined;
  let contact = known;
  if (!before || !contact) {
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
  const theirs = !before || !!browser;
  if (theirs) await keepZone(contact.id, input.timeZone);
  if (phone && theirs && !(byLink && known?.phone && known.phone !== phone)) await keepPhone(contact.id, phone, content, byLink);
  if (form.kind === "stock") {
    const productId = await matchProduct(cleanProduct(input.product));
    if (productId) {
      // Anyone can type anyone's address. A browser we do not know to be theirs can leave only a few open requests on it.
      const most = theirs ? MAX_ALERTS : MAX_STRANGER_ALERTS;
      const open = await db.$count(stockAlerts, and(eq(stockAlerts.contactId, contact.id), isNull(stockAlerts.notifiedAt)));
      if (open < most) await db.insert(stockAlerts).values({ contactId: contact.id, productId }).onConflictDoNothing();
    }
  }

  await countSignup(input.url);
  if (input.visitorId) {
    const tracked = await recordEvent({ visitorId: input.visitorId, kind: "form_submit", url: input.url ?? "", formId: form.id, variant: form.contentB ? side : undefined });
    // A visitor is joined to the contact only when the signup itself made or confirmed them, not for an address that merely exists.
    if (tracked && !before) await identify(input.visitorId, contact.id);
  }
  await emitContact("form.submitted", contact.id, { form: { id: form.id, name: form.name }, new_contact: !before, must_confirm: form.confirm && (contact.status === "pending" || contact.status === "unsubscribed") });
  const prize = content.wheel ? await drawPrize(form.id, contact.id, content.wheel.prizes, theirs) : undefined;
  const picks = content.quiz ? await quizResult(contact.id, content.quiz, input.answers, theirs) : undefined;
  // The ticket for the second step works only for whoever may change this contact. Others get one that looks the same and does nothing.
  // A capital letter for the version of the form says that the browser is known only by a link.
  const ticket = content.steps ? signToken({ k: "f", s: theirs ? contact.id : randomUUID(), l: `${form.id}.${Date.now().toString(36)}.${byLink ? side.toUpperCase() : side}` }) : undefined;
  return { ok: true, ...(prize ? { prize } : {}), ...(picks ? { picks } : {}), ...(ticket ? { ticket } : {}) };
}

/** A browser known only by a link cannot end an earlier STOP from that number: we do not know that it is the person themselves. */
async function keepPhone(contactId: string, phone: string, content: FormContent, byLink: boolean): Promise<void> {
  const saved = await setPhone(contactId, phone);
  if (saved.ok) for (const channel of content.phoneChannels ?? []) await setChannelConsent(contactId, channel, true, { keepStop: byLink });
}

const TICKET_MS = 3_600_000;
/** The second step of a form: the name and phone of the person who just signed up. Says nothing about whether the ticket was a real one. */
export async function completeSignup(input: { ticket: string; firstName?: string; phone?: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  const t = verifyToken(input.ticket);
  const [formId, at, version = ""] = (t?.k === "f" ? (t.l ?? "") : "").split(".");
  const side = version.toLowerCase();
  const byLink = version !== side;
  if (!t || !UUID.test(formId ?? "") || !(Date.now() - parseInt(at, 36) < TICKET_MS)) return failure(TOO_LATE);
  const form = await getForm(formId);
  if (!form || form.status !== "live") return failure(NOT_AVAILABLE);
  const content = (side === "b" ? form.contentB : null) ?? form.content;
  const phone = content.askPhone && input.phone?.trim() ? normalizePhone(input.phone) : null;
  if (content.askPhone && input.phone?.trim() && !phone) return failure(INVALID_PHONE);
  const [contact] = await db.select().from(contacts).where(eq(contacts.id, t.s));
  if (!contact) return { ok: true };
  const firstName = content.askFirstName && !byLink ? input.firstName?.trim().slice(0, 200) : undefined;
  if (firstName) await upsertContact({ email: contact.email, firstName });
  if (phone && !(byLink && contact.phone && contact.phone !== phone)) await keepPhone(contact.id, phone, content, byLink);
  return { ok: true };
}

/**
 * One prize for each person and form, drawn here and kept: signing up again shows the same one. An address that was already known
 * gets an answer like any other, so the wheel does not tell who is a contact.
 */
async function drawPrize(formId: string, contactId: string, prizes: NonNullable<FormContent["wheel"]>["prizes"], theirs: boolean): Promise<Prize> {
  const all = prizes.reduce((n, p) => n + p.weight, 0);
  let left = randomInt(all);
  const hit = prizes.find((p) => (left -= p.weight) < 0)!;
  const made = await db.insert(formPrizes).values({ formId, contactId, label: hit.label, code: hit.code || null }).onConflictDoNothing().returning();
  const won = made[0] ?? (await db.select().from(formPrizes).where(and(eq(formPrizes.formId, formId), eq(formPrizes.contactId, contactId))))[0];
  // For emails: {{fields.wheel_prize}} and {{fields.wheel_code}}. Only for the person's own signup, like their name; a later one of their own catches up.
  if (theirs) await db.update(contacts).set({ fields: sql`${contacts.fields} || ${JSON.stringify({ wheel_prize: won.label, wheel_code: won.code ?? "" })}::jsonb` }).where(eq(contacts.id, contactId));
  // The owner may have changed the prizes since: the wheel then stops anywhere, and the words are what was won.
  return { index: Math.max(0, prizes.findIndex((p) => p.label === won.label && (p.code || null) === won.code)), label: won.label, code: won.code };
}

const MAX_PICKS = 3;
/**
 * Keeps the answers on the contact, under the rule for names: a stranger who types someone's address changes nothing.
 * The result is the products the answers name most often; best sellers when they name none that can be bought.
 */
async function quizResult(contactId: string, quiz: FormQuiz, given: unknown, theirs: boolean): Promise<Pick[]> {
  const said = given && typeof given === "object" ? (given as Record<string, unknown>) : {};
  const fields: Record<string, string> = {};
  const votes = new Map<string, number>();
  for (const q of quiz.questions) {
    const option = Object.hasOwn(said, q.key) && Number.isInteger(said[q.key]) ? q.options[said[q.key] as number] : undefined;
    if (!option) continue;
    fields[`quiz_${q.key}`] = option.label;
    for (const p of option.products ?? []) votes.set(p, (votes.get(p) ?? 0) + 1);
  }
  if (theirs && Object.keys(fields).length) await db.update(contacts).set({ fields: sql`${contacts.fields} || ${JSON.stringify(fields)}::jsonb` }).where(eq(contacts.id, contactId));
  const finder = productFinder(new Date(), (await customerT()).locale);
  const order = [...votes].sort((a, b) => b[1] - a[1]).map(([id]) => id);
  const found = await finder.named(order);
  const list = found.length ? found : await finder.sample(MAX_PICKS);
  return list.slice(0, MAX_PICKS).map((p) => ({ name: p.name, price: p.price, image: p.image, url: p.url }));
}

const MAX_ALERTS = 50;
const MAX_STRANGER_ALERTS = 5;

/** How we know that this browser is this contact's: only by a link in an email, or for sure. Null when it is not, as far as we know. */
async function browserOf(visitorId: string | undefined, contactId: string): Promise<"link" | "own" | null> {
  if (!visitorId || !UUID.test(visitorId)) return null;
  const [v] = await db.select({ contactId: visitors.contactId, knownBy: visitors.knownBy }).from(visitors).where(eq(visitors.id, visitorId));
  return v?.contactId !== contactId ? null : v.knownBy === "link" ? "link" : "own";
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
    .set({ status: "subscribed", customerOnly: false, statusChangedAt: new Date(), confirmNonce: null, confirmWantedAt: null, confirmSends: 0 })
    .where(and(eq(contacts.id, c.id), inArray(contacts.status, ["pending", "unsubscribed"])))
    .returning({ id: contacts.id });
  if (changed.length) {
    await provenBySignup(c.id, c.confirmSentAt);
    await emitContact("contact.subscribed", c.id, { how: "confirmed" });
    await enterFlows({ type: "subscribed" }, c.id);
    // Tags the signup form gave them start their flows now that the person is real.
    const mine = await db.select({ name: tags.name }).from(contactTags).innerJoin(tags, eq(tags.id, contactTags.tagId)).where(eq(contactTags.contactId, c.id));
    for (const t of mine) await enterFlows({ type: "tag_added", tag: t.name }, c.id);
  }
  return { ok: true };
}
