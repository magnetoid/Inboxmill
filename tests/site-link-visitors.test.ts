// A browser we know only through a link in an email may belong to someone the email was forwarded to: what it may change on the contact.
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { contacts, textStops, visitors } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { startFakeSmtp } from "./helpers/smtp";
import { saveProvider } from "@/lib/providers";
import { setStatus, upsertContact } from "@/lib/contacts/service";
import { setChannelConsent, setPhone, withdrawByPhone } from "@/lib/channels/consent";
import { addSite } from "@/lib/site/sites";
import { createForm, defaultContent, setFormStatus, updateForm } from "@/lib/site/forms";
import { completeSignup, confirmSignup, deliverConfirms, subscribe } from "@/lib/site/subscribe";
import { identify, identifyByToken, identifyToken, recordEvent } from "@/lib/site/events";
import { stopBoss } from "@/lib/queue";
import type { FormContent } from "@/db/schema";

const URL_ = "https://shop.example.com/";
const OLD = "+353861111111";
const NEW = "+353862222222";
const person = async (email: string) => (await db.select().from(contacts).where(eq(contacts.email, email)))[0];
const knownBy = async (id: string) => (await db.select().from(visitors).where(eq(visitors.id, id)))[0]?.knownBy ?? null;

describe("a browser known only by a link in an email", () => {
  beforeEach(async () => {
    await resetDb();
    await addSite(URL_);
  });
  afterAll(stopBoss);

  const PHONE = { askFirstName: true, askPhone: true, phoneNote: "Texts from us.", phoneChannels: ["sms" as const] };
  async function form(content: Partial<FormContent> = PHONE, confirm = false) {
    const f = await createForm({ name: "Form", kind: "popup" });
    await updateForm(f.id, { confirm, content: { ...defaultContent(), ...content } });
    expect((await setFormStatus(f.id, "live")).ok).toBe(true);
    return f.id;
  }
  /** A browser that opened a link from an email to this person. */
  async function byLink(contactId: string) {
    const v = randomUUID();
    expect(await identifyByToken(v, identifyToken(contactId))).toBe(true);
    return v;
  }
  const send = async (input: Omit<Parameters<typeof subscribe>[0], "url">) => {
    const r = await subscribe({ ...input, url: URL_ });
    if (!r.ok) throw new Error(r.error);
    return r;
  };

  it("may add a phone number to a contact that has none, with the agreement to texts", async () => {
    const c = await makeContact({ email: "mia@example.com", firstName: "Mia" });
    await send({ formId: await form(), email: c.email, visitorId: await byLink(c.id), phone: NEW, firstName: "Mallory" });
    const now = await person(c.email);
    expect(now).toMatchObject({ phone: NEW, firstName: "Mia" });
    expect(now.smsConsentAt).toBeInstanceOf(Date);
  });

  it("cannot end a STOP that came from the number it adds", async () => {
    await withdrawByPhone(NEW, "sms");
    const c = await makeContact({ email: "mia@example.com" });
    await send({ formId: await form(), email: c.email, visitorId: await byLink(c.id), phone: NEW });
    expect(await person(c.email)).toMatchObject({ phone: NEW, smsConsentAt: null });
  });

  it("may not replace a number, but may agree to texts for the one that is there", async () => {
    const c = await makeContact({ email: "mia@example.com", firstName: "Mia" });
    await setPhone(c.id, OLD);
    const formId = await form();
    const v = await byLink(c.id);
    await send({ formId, email: c.email, visitorId: v, phone: NEW });
    expect(await person(c.email)).toMatchObject({ phone: OLD, smsConsentAt: null });
    // Whoever types the number we have changes no number. A subscriber who came from the newsletter does just that.
    await send({ formId, email: c.email, visitorId: v, phone: OLD });
    expect(await person(c.email)).toMatchObject({ phone: OLD, smsConsentAt: expect.any(Date) });
    await send({ formId, email: c.email, visitorId: v, phone: NEW });
    expect(await person(c.email)).toMatchObject({ phone: OLD, smsConsentAt: expect.any(Date) });
    // A STOP holds all the same: we do not know that it is the person.
    await withdrawByPhone(OLD, "sms");
    await send({ formId, email: c.email, visitorId: v, phone: OLD });
    expect(await person(c.email)).toMatchObject({ phone: OLD, smsConsentAt: null });
  });

  it("is held to the same in the second step of a form", async () => {
    const formId = await form({ ...PHONE, steps: true });
    const c = await makeContact({ email: "mia@example.com", firstName: "Mia" });
    const v = await byLink(c.id);
    const step = async (phone: string) => {
      const { ticket } = await send({ formId, email: c.email, visitorId: v });
      expect(await completeSignup({ ticket: ticket!, firstName: "Mallory", phone })).toEqual({ ok: true });
      return ticket!;
    };
    const ticket = await step(NEW);
    expect(await person(c.email)).toMatchObject({ phone: NEW, firstName: "Mia" });
    // The same ticket again, and a new one, change nothing any more.
    await completeSignup({ ticket, phone: OLD });
    await step(OLD);
    expect(await person(c.email)).toMatchObject({ phone: NEW, firstName: "Mia" });
    await setChannelConsent(c.id, "sms", false);
    await db.delete(textStops);
    await step(NEW);
    expect((await person(c.email)).smsConsentAt).toBeInstanceOf(Date);
    const fresh = await send({ formId, email: "fresh@example.com" });
    expect(ticket.length).toBe(fresh.ticket!.length);
  });

  it("is held to it for a buyer who never signed up, too", async () => {
    const { contact: c } = await upsertContact({ email: "buyer@example.com", firstName: "Bea", customerOnly: true });
    await setPhone(c.id, OLD);
    const v = await byLink(c.id);
    await send({ formId: await form(), email: c.email, visitorId: v, phone: NEW, firstName: "Mallory" });
    expect(await person(c.email)).toMatchObject({ phone: OLD, firstName: "Bea", smsConsentAt: null, status: "subscribed" });
    // Typing the address proved nothing.
    expect(await knownBy(v)).toBe("link");
  });

  it("someone new, and a browser known by its own signup or from before, keep every right", async () => {
    const formId = await form();
    const v = randomUUID();
    await send({ formId, email: "new@example.com", visitorId: v, phone: OLD, firstName: "Nora" });
    expect(await knownBy(v)).toBe("signup");
    // A link opened later in the same browser takes nothing away.
    await identifyByToken(v, identifyToken((await person("new@example.com")).id));
    expect(await knownBy(v)).toBe("signup");
    await send({ formId, email: "new@example.com", visitorId: v, phone: NEW });
    const now = await person("new@example.com");
    expect(now).toMatchObject({ phone: NEW, firstName: "Nora" });
    expect(now.smsConsentAt).toBeInstanceOf(Date);

    const c = await makeContact({ email: "before@example.com" });
    await setPhone(c.id, OLD);
    const old = randomUUID();
    await db.insert(visitors).values({ id: old, contactId: c.id });
    await send({ formId, email: c.email, visitorId: old, phone: NEW });
    expect((await person(c.email)).phone).toBe(NEW);
  });

  it("someone new who signs up in a browser that a link tied to another contact belongs to the new one", async () => {
    const c = await makeContact({ email: "mia@example.com" });
    const v = await byLink(c.id);
    await send({ formId: await form(), email: "friend@example.com", visitorId: v, phone: NEW });
    const friend = await person("friend@example.com");
    expect(friend.phone).toBe(NEW);
    expect((await db.select().from(visitors).where(eq(visitors.id, v)))[0]).toMatchObject({ contactId: friend.id, knownBy: "signup" });
  });

  it("typing the address does not make it a signup; confirming from the inbox does, for the browser that asked", async () => {
    const smtp = await startFakeSmtp();
    try {
      await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Tea Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
      const formId = await form(PHONE, true);
      const c = await makeContact({ email: "back@example.com" });
      await setStatus(c.id, "unsubscribed");
      const [asked, other, earlier] = [await byLink(c.id), await byLink(c.id), await byLink(c.id)];
      await recordEvent({ visitorId: other, kind: "page_view", url: URL_ });
      await send({ formId, email: c.email, visitorId: earlier });
      await db.execute(sql`update site_events set created_at = now() - interval '3 days' where visitor_id = ${earlier}`);
      await send({ formId, email: c.email, visitorId: asked });
      await identify(asked, c.id);
      expect(await knownBy(asked)).toBe("link");
      await deliverConfirms();
      const token = smtp.messages[0].html.match(/href="[^"]*\/c\/([^"]+)"/)![1];
      expect(await confirmSignup(token)).toEqual({ ok: true });
      expect([await knownBy(asked), await knownBy(other), await knownBy(earlier)]).toEqual(["signup", "link", "link"]);
      await setPhone(c.id, OLD);
      await send({ formId, email: c.email, visitorId: asked, phone: NEW });
      expect((await person(c.email)).phone).toBe(NEW);
    } finally {
      await smtp.stop();
    }
  });

  it("confirming proves nothing about a forwarded browser when the person may have asked in another one", async () => {
    const smtp = await startFakeSmtp();
    try {
      await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Tea Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
      const formId = await form(PHONE, true);
      const c = await makeContact({ email: "mia@example.com" });
      await setStatus(c.id, "unsubscribed");
      const reader = await byLink(c.id);
      await send({ formId, email: c.email, visitorId: reader });
      // Mia herself, on a phone nobody knows.
      const phone = randomUUID();
      await send({ formId, email: c.email, visitorId: phone });
      await deliverConfirms();
      const token = smtp.messages.at(-1)!.html.match(/href="[^"]*\/c\/([^"]+)"/)![1];
      expect(await confirmSignup(token)).toEqual({ ok: true });
      expect(await knownBy(reader)).toBe("link");
    } finally {
      await smtp.stop();
    }
  });
});
