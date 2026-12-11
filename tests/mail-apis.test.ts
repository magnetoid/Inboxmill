import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { connections, contacts, events, sends } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { startFake, type FakeReply, type FakeRequest } from "./helpers/fake-server";
import { createCampaign } from "@/lib/campaigns/service";
import { getActiveProvider, getActiveProviderRow, saveProvider } from "@/lib/providers";
import { createPostmarkProvider } from "@/lib/providers/postmark";
import { createResendProvider } from "@/lib/providers/resend";
import { createMailgunProvider } from "@/lib/providers/mailgun";
import { createSendgridProvider } from "@/lib/providers/sendgrid";
import { mailHookUrl } from "@/lib/providers/hooks";
import type { MailProvider, OutgoingEmail } from "@/lib/providers/types";
import { POST as hook } from "@/app/api/webhooks/mail/[connector]/[token]/route";
import { stopBoss } from "@/lib/queue";

const mail: OutgoingEmail = {
  to: "ana@example.com",
  subject: "Hello there",
  html: "<p>Hi</p>",
  text: "Hi",
  headers: { "List-Unsubscribe": "<https://example.com/u/abc>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
};
const from = { fromName: 'Fern "and" Kettle', fromEmail: "shop@example.com" };

let answer: (r: FakeRequest) => FakeReply | undefined = () => undefined;
let fake: Awaited<ReturnType<typeof startFake>>;
beforeAll(async () => {
  fake = await startFake((r) => answer(r));
  for (const k of ["POSTMARK", "RESEND", "MAILGUN", "SENDGRID"]) process.env[`${k}_API_BASE`] = fake.url;
});
afterAll(async () => {
  await fake.stop();
  await stopBoss();
});
afterEach(() => {
  fake.requests.length = 0;
  answer = () => undefined;
});

type Make = () => MailProvider;
const providers: { name: string; make: Make; ok: FakeReply; id: string }[] = [
  { name: "Postmark", make: () => createPostmarkProvider({ kind: "postmark", serverToken: "pm-token", messageStream: "broadcast" }, from), ok: { body: { ErrorCode: 0, MessageID: "pm-1" } }, id: "pm-1" },
  { name: "Resend", make: () => createResendProvider({ kind: "resend", apiKey: "re_key" }, from), ok: { body: { id: "re-1" } }, id: "re-1" },
  { name: "Mailgun", make: () => createMailgunProvider({ kind: "mailgun", domain: "mg.example.com", region: "eu", apiKey: "mg-key" }, from), ok: { body: { id: "<mg-1@mg.example.com>", message: "Queued" } }, id: "mg-1@mg.example.com" },
  { name: "SendGrid", make: () => createSendgridProvider({ kind: "sendgrid", apiKey: "SG.key" }, from), ok: { status: 202, body: "", headers: { "x-message-id": "sg-1" } }, id: "sg-1" },
];

describe("sending through an API provider", () => {
  it("Postmark gets the token, the stream, our headers, and no tracking of its own", async () => {
    answer = () => providers[0].ok;
    expect(await providers[0].make().send(mail)).toEqual({ ok: true, messageId: "pm-1" });
    const r = fake.requests[0];
    expect([r.method, r.path, r.headers["x-postmark-server-token"]]).toEqual(["POST", "/email", "pm-token"]);
    expect(r.body).toMatchObject({ From: '"Fern \\"and\\" Kettle" <shop@example.com>', To: "ana@example.com", Subject: "Hello there", HtmlBody: "<p>Hi</p>", TextBody: "Hi", MessageStream: "broadcast", TrackOpens: false, TrackLinks: "None" });
    expect(r.body.Headers).toContainEqual({ Name: "List-Unsubscribe", Value: "<https://example.com/u/abc>" });
  });

  it("Resend gets a bearer key and our headers", async () => {
    answer = () => providers[1].ok;
    expect(await providers[1].make().send(mail)).toEqual({ ok: true, messageId: "re-1" });
    const r = fake.requests[0];
    expect([r.method, r.path, r.headers.authorization]).toEqual(["POST", "/emails", "Bearer re_key"]);
    expect(r.body).toMatchObject({ to: ["ana@example.com"], subject: "Hello there", html: "<p>Hi</p>", text: "Hi", headers: mail.headers });
  });

  it("Mailgun gets a form on the domain, headers as h: fields, and the id without brackets comes back", async () => {
    answer = () => providers[2].ok;
    expect(await providers[2].make().send(mail)).toEqual({ ok: true, messageId: "mg-1@mg.example.com" });
    const r = fake.requests[0];
    expect([r.method, r.path, r.headers.authorization]).toEqual(["POST", "/v3/mg.example.com/messages", `Basic ${Buffer.from("api:mg-key").toString("base64")}`]);
    const form = new URLSearchParams(r.raw.toString());
    expect(form.get("to")).toBe("ana@example.com");
    expect(form.get("h:List-Unsubscribe-Post")).toBe("List-Unsubscribe=One-Click");
    expect(form.get("o:tracking")).toBe("no");
  });

  it("SendGrid answers with no body; the id is in a header", async () => {
    answer = () => providers[3].ok;
    expect(await providers[3].make().send(mail)).toEqual({ ok: true, messageId: "sg-1" });
    const r = fake.requests[0];
    expect([r.method, r.path, r.headers.authorization]).toEqual(["POST", "/v3/mail/send", "Bearer SG.key"]);
    expect(r.body.personalizations).toEqual([{ to: [{ email: "ana@example.com" }] }]);
    expect(r.body.content).toEqual([{ type: "text/plain", value: "Hi" }, { type: "text/html", value: "<p>Hi</p>" }]);
    expect(r.body.tracking_settings).toMatchObject({ click_tracking: { enable: false }, open_tracking: { enable: false } });
  });

  describe.each(providers)("$name failures", ({ make }) => {
    it("a refused key is about the account, not the person", async () => {
      answer = () => ({ status: 401, body: { message: "Bad key" } });
      expect(await make().send(mail)).toMatchObject({ ok: false, permanent: false, scope: "account" });
    });
    it("too many at once is temporary", async () => {
      answer = () => ({ status: 429, body: { message: "Slow down" } });
      expect(await make().send(mail)).toMatchObject({ ok: false, permanent: false });
      expect(await make().send(mail)).not.toHaveProperty("scope");
    });
    it("a server error is temporary", async () => {
      answer = () => ({ status: 503, body: { message: "Down" } });
      const r = await make().send(mail);
      expect(r).toMatchObject({ ok: false, permanent: false });
      expect(r).not.toHaveProperty("scope");
    });
    it("an answer that cannot be read may mean it went out", async () => {
      answer = () => ({ status: 200, body: "<html>oops" });
      expect(await make().send(mail)).toMatchObject({ ok: false, scope: "unknown" });
    });
    it("a service that cannot be reached is temporary", async () => {
      const gone = await startFake(() => undefined);
      await gone.stop();
      process.env.POSTMARK_API_BASE = process.env.RESEND_API_BASE = process.env.MAILGUN_API_BASE = process.env.SENDGRID_API_BASE = gone.url;
      try {
        const r = await make().send(mail);
        expect(r).toMatchObject({ ok: false, permanent: false });
        expect(r).not.toHaveProperty("scope");
      } finally {
        for (const k of ["POSTMARK", "RESEND", "MAILGUN", "SENDGRID"]) process.env[`${k}_API_BASE`] = fake.url;
      }
    });
  });

  it("a bad recipient is permanent", async () => {
    answer = () => ({ status: 422, body: { ErrorCode: 300, Message: "Invalid 'To' address" } });
    expect(await providers[0].make().send(mail)).toMatchObject({ ok: false, permanent: true });
    answer = () => ({ status: 422, body: { statusCode: 422, name: "validation_error", message: "Invalid `to` field." } });
    expect(await providers[1].make().send(mail)).toMatchObject({ ok: false, permanent: true });
    answer = () => ({ status: 400, body: { message: "to parameter is not a valid address" } });
    expect(await providers[2].make().send(mail)).toMatchObject({ ok: false, permanent: true });
    answer = () => ({ status: 400, body: { errors: [{ message: "Does not contain a valid address.", field: "personalizations.0.to.0.email" }] } });
    expect(await providers[3].make().send(mail)).toMatchObject({ ok: false, permanent: true });
  });

  it("a sender the service has not confirmed stops the campaign", async () => {
    answer = () => ({ status: 422, body: { ErrorCode: 400, Message: "The 'From' address you supplied is not a Sender Signature" } });
    expect(await providers[0].make().send(mail)).toMatchObject({ scope: "account" });
    answer = () => ({ status: 422, body: { statusCode: 422, name: "invalid_from_address", message: "Invalid `from` field." } });
    expect(await providers[1].make().send(mail)).toMatchObject({ scope: "account" });
    answer = () => ({ status: 429, body: { statusCode: 429, name: "monthly_quota_exceeded", message: "You have reached your monthly quota." } });
    expect(await providers[1].make().send(mail)).toMatchObject({ scope: "account" });
    answer = () => ({ status: 404, body: { message: "Domain not found: mg.example.com" } });
    expect(await providers[2].make().send(mail)).toMatchObject({ scope: "account" });
    answer = () => ({ status: 403, body: { errors: [{ message: "The from address does not match a verified Sender Identity." }] } });
    expect(await providers[3].make().send(mail)).toMatchObject({ scope: "account" });
  });

  it("checks the key with the service", async () => {
    answer = (r) => (r.path === "/server" ? { body: { Name: "Shop" } } : r.path === "/domains" ? { status: 401, body: { name: "restricted_api_key" } } : r.path === "/v3/domains/mg.example.com" ? { body: { domain: {} } } : r.path === "/v3/scopes" ? { body: { scopes: ["mail.send"] } } : undefined);
    for (const p of providers) expect(await p.make().verify()).toEqual({ ok: true });
    answer = (r) => (r.path === "/v3/scopes" ? { body: { scopes: ["stats.read"] } } : { status: 401, body: {} });
    for (const p of providers) expect(await p.make().verify()).toMatchObject({ ok: false });
  });
});

describe("saving an API provider", () => {
  beforeEach(resetDb);
  const sender = { fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 10 };

  it("keeps the key encrypted and out of what screens see, and keeps it when left empty", async () => {
    await saveProvider({ kind: "mailgun", domain: "mg.example.com", region: "eu", apiKey: "mg-secret-key", ...sender });
    const [row] = await db.select().from(connections);
    expect(JSON.stringify(row)).not.toContain("mg-secret-key");
    expect((await getActiveProviderRow())!.config).toEqual({ domain: "mg.example.com", region: "eu" });
    await saveProvider({ kind: "mailgun", domain: "mg.example.com", region: "us", apiKey: "", ...sender });
    answer = () => ({ body: { id: "<x@y>" } });
    const active = (await getActiveProvider())!;
    expect(active.kind).toBe("mailgun");
    await active.provider.send(mail);
    expect(fake.requests[0].headers.authorization).toBe(`Basic ${Buffer.from("api:mg-secret-key").toString("base64")}`);
  });

  it("asks for the key when switching to a provider with none saved", async () => {
    await saveProvider({ kind: "postmark", serverToken: "t", messageStream: "broadcast", ...sender });
    await expect(saveProvider({ kind: "resend", apiKey: "", ...sender })).rejects.toThrow("Enter the API key.");
  });
});

describe("bounce and complaint reports", () => {
  beforeEach(resetDb);
  const sender = { fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 10 };

  async function seed(messageId: string, email = "ana@example.com") {
    const contact = await makeContact({ email });
    const campaign = await createCampaign("C");
    const [send] = await db.insert(sends).values({ campaignId: campaign.id, contactId: contact.id, email, status: "sent", providerMessageId: messageId }).returning();
    return { contact, send };
  }
  const post = (url: string, body: unknown, headers: Record<string, string> = {}) => {
    const u = new URL(url);
    const [, , , , connector, token] = u.pathname.split("/");
    return hook(new Request(url, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers } }), { params: Promise.resolve({ connector, token }) });
  };
  const status = async (id: string) => (await db.select().from(contacts).where(eq(contacts.id, id)))[0].status;

  it("Postmark: a hard bounce suppresses, a soft one is only noted, and a repeat counts once", async () => {
    await saveProvider({ kind: "postmark", serverToken: "t", messageStream: "broadcast", ...sender });
    const hard = await seed("pm-1");
    const soft = await seed("pm-2", "bo@example.com");
    const url = (await mailHookUrl("postmark"));
    const bounce = { RecordType: "Bounce", ID: 42, Type: "HardBounce", MessageID: "pm-1", Email: "ana@example.com", Description: "No such user", Inactive: true };
    expect((await post(url, bounce)).status).toBe(200);
    expect((await post(url, bounce)).status).toBe(200);
    expect((await post(url, { RecordType: "Bounce", ID: 43, Type: "SoftBounce", MessageID: "pm-2", Email: "bo@example.com", Inactive: false })).status).toBe(200);
    expect(await status(hard.contact.id)).toBe("bounced");
    expect(await status(soft.contact.id)).toBe("subscribed");
    expect(await db.select().from(events)).toHaveLength(2);
    expect((await getActiveProviderRow())!.lastNotificationAt).toBeInstanceOf(Date);
  });

  it("asks for a report again when it comes before the email's id is stored, and for one it failed to handle", async () => {
    await saveProvider({ kind: "postmark", serverToken: "t", messageStream: "broadcast", ...sender });
    const { contact, send } = await seed("pm-9");
    await db.update(sends).set({ status: "handing", handedAt: new Date(), providerMessageId: null }).where(eq(sends.id, send.id));
    const bounce = { RecordType: "Bounce", ID: 90, Type: "HardBounce", MessageID: "pm-9", Email: "ana@example.com", Inactive: true };
    const early = await post((await mailHookUrl("postmark")), bounce);
    expect(early.status).toBe(503);
    expect(await status(contact.id)).toBe("subscribed");
    await db.update(sends).set({ status: "sent", providerMessageId: "pm-9" }).where(eq(sends.id, send.id));
    expect((await post((await mailHookUrl("postmark")), bounce)).status).toBe(200);
    expect(await status(contact.id)).toBe("bounced");
    // A report about an email we never sent is accepted and dropped, not asked for again.
    expect((await post((await mailHookUrl("postmark")), { ...bounce, ID: 91, MessageID: "elsewhere", Email: "zed@example.com" })).status).toBe(200);
  });

  it("Resend: a complaint unsubscribes for good", async () => {
    await saveProvider({ kind: "resend", apiKey: "k", ...sender });
    const s = await seed("re-1");
    expect((await post((await mailHookUrl("resend")), { type: "email.complained", data: { email_id: "re-1", to: ["ana@example.com"] } }, { "svix-id": "msg_1" })).status).toBe(200);
    expect(await status(s.contact.id)).toBe("complained");
  });

  it("Mailgun: a permanent failure bounces, matched on the id without brackets", async () => {
    await saveProvider({ kind: "mailgun", domain: "mg.example.com", region: "us", apiKey: "k", ...sender });
    const s = await seed("mg-1@mg.example.com");
    const body = { signature: {}, "event-data": { id: "ev-1", event: "failed", severity: "permanent", recipient: "ana@example.com", message: { headers: { "message-id": "mg-1@mg.example.com" } }, "delivery-status": { description: "No mailbox" } } };
    expect((await post((await mailHookUrl("mailgun")), body)).status).toBe(200);
    expect(await status(s.contact.id)).toBe("bounced");
  });

  it("SendGrid: a list of events, matched on the start of the message id", async () => {
    await saveProvider({ kind: "sendgrid", apiKey: "k", ...sender });
    const a = await seed("sg-1");
    const b = await seed("sg-2", "bo@example.com");
    const body = [
      { email: "ana@example.com", event: "bounce", type: "bounce", sg_event_id: "e1", sg_message_id: "sg-1.filter0001.1.0", reason: "550 no user" },
      { email: "bo@example.com", event: "spamreport", sg_event_id: "e2", sg_message_id: "sg-2.filter0001.2.0" },
      { email: "bo@example.com", event: "delivered", sg_event_id: "e3", sg_message_id: "sg-2.filter0001.2.0" },
    ];
    expect((await post((await mailHookUrl("sendgrid")), body)).status).toBe(200);
    expect([await status(a.contact.id), await status(b.contact.id)]).toEqual(["bounced", "complained"]);
  });

  it("refuses a wrong address, and reports for a provider that is not the one in use", async () => {
    await saveProvider({ kind: "postmark", serverToken: "t", messageStream: "broadcast", ...sender });
    const s = await seed("pm-1");
    const bounce = { RecordType: "Bounce", ID: 1, Type: "HardBounce", MessageID: "pm-1", Email: "ana@example.com" };
    expect((await post((await mailHookUrl("postmark")).replace(/[^/]+$/, "wrong-token-wrong-token-wrong-tok"), bounce)).status).toBe(404);
    expect((await post((await mailHookUrl("resend")), bounce)).status).toBe(404);
    expect(await status(s.contact.id)).toBe("subscribed");
  });

  it("a made-up report about an email we never sent changes nothing", async () => {
    await saveProvider({ kind: "postmark", serverToken: "t", messageStream: "broadcast", ...sender });
    const s = await seed("pm-1");
    expect((await post((await mailHookUrl("postmark")), { RecordType: "Bounce", ID: 9, Type: "HardBounce", MessageID: "pm-other", Email: "ana@example.com" })).status).toBe(200);
    expect(await status(s.contact.id)).toBe("subscribed");
  });
});
