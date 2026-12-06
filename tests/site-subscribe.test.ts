import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { contacts } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { startFakeSmtp } from "./helpers/smtp";
import { saveProvider } from "@/lib/providers";
import { getContact, setStatus } from "@/lib/contacts/service";
import { countRecipients } from "@/lib/contacts/filter";
import { createForm, getForm, listLiveForms, setFormStatus, updateForm } from "@/lib/site/forms";
import { confirmSignup, deliverConfirms, prunePending, subscribe as rawSubscribe } from "@/lib/site/subscribe";
import { sql } from "drizzle-orm";
import { signToken } from "@/lib/crypto";
import { stopBoss } from "@/lib/queue";

type Smtp = Awaited<ReturnType<typeof startFakeSmtp>>;
const byEmail = async (email: string) => (await db.select().from(contacts).where(eq(contacts.email, email)))[0];
const confirmLink = (html: string) => html.match(/href="[^"]*\/c\/([^"]+)"/)![1];

describe("website signups", () => {
  let smtp: Smtp | undefined;
  beforeEach(async () => {
    await resetDb();
  });
  // The confirmation email goes out from the worker; here it is delivered right after each signup.
  const subscribe = async (input: Parameters<typeof rawSubscribe>[0]) => {
    const r = await rawSubscribe(input);
    await deliverConfirms();
    return r;
  };
  afterEach(async () => {
    await smtp?.stop();
    smtp = undefined;
  });
  afterAll(stopBoss);
  async function provider() {
    smtp = await startFakeSmtp();
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Tea Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
    return smtp;
  }
  async function liveForm(confirm: boolean, tags: string[] = ["newsletter"]) {
    const f = await createForm({ name: "Welcome popup", kind: "popup" });
    await updateForm(f.id, { confirm, tags });
    expect(await setFormStatus(f.id, "live")).toEqual({ ok: true });
    return f.id;
  }

  it("a form that confirms by email cannot go live without a mail provider", async () => {
    const f = await createForm({ name: "Popup", kind: "popup" });
    expect((await getForm(f.id))?.confirm).toBe(true);
    expect(await setFormStatus(f.id, "live")).toEqual({ ok: false, error: "Connect a mail provider in Settings first, or switch off “Confirm by email”." });
    expect(await listLiveForms()).toHaveLength(0);
    await updateForm(f.id, { confirm: false });
    expect(await setFormStatus(f.id, "live")).toEqual({ ok: true });
    expect((await listLiveForms()).map((x) => x.id)).toEqual([f.id]);
  });

  it("without confirming, a new person is subscribed at once with the form's tags and source", async () => {
    const id = await liveForm(false);
    expect(await subscribe({ formId: id, email: " New@Example.com ", firstName: "Nia" })).toEqual({ ok: true });
    const c = await getContact((await byEmail("new@example.com")).id);
    expect(c).toMatchObject({ status: "subscribed", firstName: "Nia", tags: ["newsletter"], source: "Form: Welcome popup" });
  });

  it("with confirming, a new person waits, gets one email, and is subscribed by the link", async () => {
    const mail = await provider();
    const id = await liveForm(true);
    expect(await subscribe({ formId: id, email: "wait@example.com" })).toEqual({ ok: true });
    expect((await byEmail("wait@example.com")).status).toBe("pending");
    expect(await countRecipients(null)).toBe(0);
    expect(mail.messages).toHaveLength(1);
    expect(mail.messages[0]).toMatchObject({ to: "wait@example.com", subject: "Confirm your subscription to Tea Shop" });
    // asking again straight away does not send a second email
    await subscribe({ formId: id, email: "wait@example.com" });
    expect(mail.messages).toHaveLength(1);

    const token = confirmLink(mail.messages[0].html);
    expect(await confirmSignup(token)).toEqual({ ok: true });
    expect((await byEmail("wait@example.com")).status).toBe("subscribed");
    expect(await countRecipients(null)).toBe(1);
    expect(await confirmSignup(token)).toEqual({ ok: true }); // a second click is harmless
  });

  it("someone already subscribed only gets the tags added", async () => {
    const mail = await provider();
    const p = await makeContact({ email: "here@example.com", firstName: "Hera" });
    const id = await liveForm(true, ["vip"]);
    expect(await subscribe({ formId: id, email: "here@example.com", firstName: "Changed" })).toEqual({ ok: true });
    expect(await getContact(p.id)).toMatchObject({ status: "subscribed", firstName: "Hera", tags: ["vip"], source: null });
    expect(mail.messages).toHaveLength(0);
  });

  it("an unsubscribed person comes back only by confirming themselves", async () => {
    const mail = await provider();
    const p = await makeContact({ email: "back@example.com" });
    await setStatus(p.id, "unsubscribed");
    const open = await liveForm(false);
    await subscribe({ formId: open, email: "back@example.com" });
    expect((await byEmail("back@example.com")).status).toBe("unsubscribed");
    expect(mail.messages).toHaveLength(0);

    const careful = await liveForm(true);
    await subscribe({ formId: careful, email: "back@example.com" });
    expect((await byEmail("back@example.com")).status).toBe("unsubscribed");
    expect(mail.messages).toHaveLength(1);
    expect(await confirmSignup(confirmLink(mail.messages[0].html))).toEqual({ ok: true });
    expect((await byEmail("back@example.com")).status).toBe("subscribed");
    expect(await countRecipients(null)).toBe(1);
  });

  it("bounced and complained addresses are never mailed or changed", async () => {
    const mail = await provider();
    const id = await liveForm(true);
    for (const status of ["bounced", "complained"] as const) {
      const p = await makeContact({ email: `${status}@example.com` });
      await setStatus(p.id, status);
      expect(await subscribe({ formId: id, email: `${status}@example.com` })).toEqual({ ok: true });
      expect((await byEmail(`${status}@example.com`)).status).toBe(status);
    }
    expect(mail.messages).toHaveLength(0);
  });

  it("refuses bad input and forms that are not live, and only tokens made for confirming", async () => {
    const id = await liveForm(false);
    expect(await subscribe({ formId: id, email: "nope" })).toEqual({ ok: false, error: "Enter a valid email address." });
    expect(await subscribe({ formId: "00000000-0000-4000-8000-000000000000", email: "a@example.com" })).toEqual({ ok: false, error: "This form is not available." });
    await setFormStatus(id, "paused");
    expect(await subscribe({ formId: id, email: "a@example.com" })).toEqual({ ok: false, error: "This form is not available." });
    expect(await db.select().from(contacts)).toHaveLength(0);

    const p = await makeContact({ email: "other@example.com" });
    await setStatus(p.id, "unsubscribed");
    for (const k of ["u", "o", "c", "v", "s"] as const) expect(await confirmSignup(signToken({ k, s: p.id, l: "guess" }))).toEqual({ ok: false });
    expect(await confirmSignup("garbage")).toEqual({ ok: false });
    expect((await byEmail("other@example.com")).status).toBe("unsubscribed");
  });

  it("holds confirmation emails back after 300 in an hour, and sends them later", async () => {
    const mail = await provider();
    const id = await liveForm(true);
    await db.execute(sql`insert into contacts (email, status, confirm_sent_at) select 'bulk' || g || '@example.com', 'pending', now() - interval '30 minutes' from generate_series(1, 300) g`);
    await subscribe({ formId: id, email: "late@example.com" });
    expect(mail.messages).toHaveLength(0);
    expect((await byEmail("late@example.com")).confirmWantedAt).not.toBeNull();
    await db.execute(sql`update contacts set confirm_sent_at = now() - interval '2 hours' where email like 'bulk%'`);
    await deliverConfirms();
    expect(mail.messages.map((m) => m.to)).toEqual(["late@example.com"]);
  });

  it("mails one address at most three times, with a day between after the second", async () => {
    const mail = await provider();
    const id = await liveForm(true);
    const ago = (interval: string) => db.execute(sql`update contacts set confirm_sent_at = now() - ${interval}::interval where email = 'again@example.com'`);
    await subscribe({ formId: id, email: "again@example.com" });
    await ago("11 minutes");
    await subscribe({ formId: id, email: "again@example.com" });
    expect(mail.messages).toHaveLength(2);
    await ago("2 hours");
    await subscribe({ formId: id, email: "again@example.com" });
    expect(mail.messages).toHaveLength(2);
    await ago("25 hours");
    await subscribe({ formId: id, email: "again@example.com" });
    expect(mail.messages).toHaveLength(3);
    await ago("30 days");
    await subscribe({ formId: id, email: "again@example.com" });
    expect(mail.messages).toHaveLength(3);
  });

  it("an old confirmation email cannot bring someone back after they unsubscribed again", async () => {
    const mail = await provider();
    const id = await liveForm(true);
    await subscribe({ formId: id, email: "once@example.com" });
    const oldToken = confirmLink(mail.messages[0].html);
    expect(await confirmSignup(oldToken)).toEqual({ ok: true });
    const c = await byEmail("once@example.com");
    await setStatus(c.id, "unsubscribed");
    // Someone holding the old email asks for a new confirmation, then tries the old link.
    await subscribe({ formId: id, email: "once@example.com" });
    expect(mail.messages).toHaveLength(2);
    expect(await confirmSignup(oldToken)).toEqual({ ok: false });
    expect((await byEmail("once@example.com")).status).toBe("unsubscribed");
    expect(await confirmSignup(confirmLink(mail.messages[1].html))).toEqual({ ok: true });
    expect((await byEmail("once@example.com")).status).toBe("subscribed");
  });

  it("a confirmation link stops working after seven days, and people who never confirm are removed after thirty", async () => {
    const mail = await provider();
    const id = await liveForm(true);
    await subscribe({ formId: id, email: "slow@example.com" });
    await db.execute(sql`update contacts set confirm_sent_at = now() - interval '8 days' where email = 'slow@example.com'`);
    expect(await confirmSignup(confirmLink(mail.messages[0].html))).toEqual({ ok: false });
    expect(await prunePending()).toBe(0);
    await db.execute(sql`update contacts set created_at = now() - interval '31 days'`);
    await makeContact({ email: "stays@example.com" });
    expect(await prunePending()).toBe(1);
    expect((await db.select().from(contacts)).map((x) => x.email)).toEqual(["stays@example.com"]);
  });

  it("signing up does not wait for the mail provider", async () => {
    const mail = await provider();
    const id = await liveForm(true);
    await rawSubscribe({ formId: id, email: "quick@example.com" });
    expect(mail.messages).toHaveLength(0); // nothing is sent inside the visitor's request
    await deliverConfirms();
    expect(mail.messages).toHaveLength(1);
  });
});
