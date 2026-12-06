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
import { confirmSignup, resetSignupLimits, subscribe } from "@/lib/site/subscribe";
import { signToken } from "@/lib/crypto";
import { stopBoss } from "@/lib/queue";

type Smtp = Awaited<ReturnType<typeof startFakeSmtp>>;
const byEmail = async (email: string) => (await db.select().from(contacts).where(eq(contacts.email, email)))[0];
const confirmLink = (html: string) => html.match(/href="[^"]*\/c\/([^"]+)"/)![1];

describe("website signups", () => {
  let smtp: Smtp | undefined;
  beforeEach(async () => {
    await resetDb();
    resetSignupLimits();
  });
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
    for (const k of ["u", "o", "c", "v"] as const) expect(await confirmSignup(signToken({ k, s: p.id }))).toEqual({ ok: false });
    expect(await confirmSignup("garbage")).toEqual({ ok: false });
    expect((await byEmail("other@example.com")).status).toBe("unsubscribed");
  });

  it("stops sending confirmation emails after 300 in an hour", async () => {
    const mail = await provider();
    const id = await liveForm(true);
    resetSignupLimits(299);
    await subscribe({ formId: id, email: "one@example.com" });
    await subscribe({ formId: id, email: "two@example.com" });
    expect(mail.messages.map((m) => m.to)).toEqual(["one@example.com"]);
    expect((await byEmail("two@example.com")).status).toBe("pending");
  });
});
