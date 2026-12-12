import { generateKeyPairSync, createSign } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { contacts, events, links, sends, suppressions } from "@/db/schema";
import { signToken } from "@/lib/crypto";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { campaignStats } from "@/lib/campaigns/stats";
import { countRecipients } from "@/lib/contacts/filter";
import { createCampaign } from "@/lib/campaigns/service";
import { getActiveProviderRow, saveProvider } from "@/lib/providers";
import { stopBoss } from "@/lib/queue";
import { handleSns, snsStringToSign, verifySnsMessage, type SnsMessage } from "@/lib/campaigns/sns";
import { GET as openRoute } from "@/app/t/o/[token]/route";
import { GET as clickRoute } from "@/app/t/c/[token]/route";
import { POST as oneClick } from "@/app/api/unsubscribe/[token]/route";
import UnsubscribePage from "@/app/u/[token]/page";

const ctx = (token: string) => ({ params: Promise.resolve({ token }) });
const req = (path: string, init?: RequestInit) => new Request(`http://localhost:3999${path}`, init);

async function seed(email = "ana@example.com") {
  const contact = await makeContact({ email });
  const campaign = await createCampaign("C");
  const [link] = await db.insert(links).values({ campaignId: campaign.id, url: "https://shop.example.com/teas?a=1&amp;b=2" }).returning();
  const [send] = await db.insert(sends).values({ campaignId: campaign.id, contactId: contact.id, email, status: "sent", providerMessageId: "ses-msg-1" }).returning();
  return { contact, campaign, link, send };
}
const sendRow = async (id: string) => (await db.select().from(sends).where(eq(sends.id, id)))[0];
const contactRow = async (id: string) => (await db.select().from(contacts).where(eq(contacts.id, id)))[0];
const eventKinds = async () => (await db.select().from(events)).map((e) => e.kind).sort();

describe("tracking and unsubscribe", () => {
  beforeEach(resetDb);
  afterAll(stopBoss);

  it("open twice gives one first-opened time and two events", async () => {
    const { send } = await seed();
    const token = signToken({ k: "o", s: send.id });
    const r1 = await openRoute(req(`/t/o/${token}`), ctx(token));
    expect(r1.status).toBe(200);
    expect(r1.headers.get("content-type")).toBe("image/gif");
    expect(r1.headers.get("cache-control")).toContain("no-store");
    const first = (await sendRow(send.id)).firstOpenedAt;
    expect(first).toBeInstanceOf(Date);
    await openRoute(req(`/t/o/${token}`), ctx(token));
    expect((await sendRow(send.id)).firstOpenedAt?.getTime()).toBe(first!.getTime());
    expect(await eventKinds()).toEqual(["open", "open"]);
  });

  // Mail services load images by themselves, often within a second or two of the email arriving.
  describe("an image loaded by a machine", () => {
    const open = async (sendId: string, agent?: string) => {
      const token = signToken({ k: "o", s: sendId });
      return openRoute(req(`/t/o/${token}`, agent ? { headers: { "user-agent": agent } } : undefined), ctx(token));
    };
    const sentAgo = (id: string, ms: number) => db.update(sends).set({ sentAt: new Date(Date.now() - ms) }).where(eq(sends.id, id));

    it("is not an open when it comes seconds after sending", async () => {
      const { send, campaign } = await seed();
      await sentAgo(send.id, 1_500);
      const r = await open(send.id);
      expect(r.headers.get("content-type")).toBe("image/gif");
      expect((await sendRow(send.id)).firstOpenedAt).toBeNull();
      expect(await eventKinds()).toEqual(["auto_open"]);
      expect((await campaignStats(campaign.id)).opened).toBe(0);
    });

    it("is not an open when it comes before the send is written down", async () => {
      const { send } = await seed();
      await db.update(sends).set({ status: "handing", sentAt: null }).where(eq(sends.id, send.id));
      await open(send.id);
      expect((await sendRow(send.id)).firstOpenedAt).toBeNull();
      expect(await eventKinds()).toEqual(["auto_open"]);
    });

    it("does not put the person in the filter for people who opened", async () => {
      const { send } = await seed();
      await sentAgo(send.id, 1_500);
      await open(send.id);
      const opened = { version: 1 as const, match: "all" as const, conditions: [{ type: "email" as const, op: "opened" as const, days: 30 }] };
      expect(await countRecipients(opened)).toBe(0);
    });

    it("leaves a later open to count as the first", async () => {
      const { send } = await seed();
      await sentAgo(send.id, 1_500);
      await open(send.id);
      await sentAgo(send.id, 60_000);
      await open(send.id);
      expect((await sendRow(send.id)).firstOpenedAt).toBeInstanceOf(Date);
      expect(await eventKinds()).toEqual(["auto_open", "open"]);
    });

    it("does not stop a quick click from counting as an open", async () => {
      const { send, link } = await seed();
      await sentAgo(send.id, 1_500);
      const token = signToken({ k: "c", s: send.id, l: link.id });
      await clickRoute(req(`/t/c/${token}`), ctx(token));
      expect((await sendRow(send.id)).firstOpenedAt).toBeInstanceOf(Date);
    });

    it("keeps the name of the program that loaded the image, cut to a sane length", async () => {
      const { send } = await seed();
      await sentAgo(send.id, 60_000);
      await open(send.id, `GoogleImageProxy ${"x".repeat(1000)}`);
      const [e] = await db.select().from(events);
      expect(String(e.meta.agent)).toMatch(/^GoogleImageProxy x+$/);
      expect(String(e.meta.agent)).toHaveLength(300);
    });
  });

  it("a bad open token still returns the image and records nothing", async () => {
    const r = await openRoute(req("/t/o/garbage"), ctx("garbage"));
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("image/gif");
    expect(await eventKinds()).toEqual([]);
  });

  it("click redirects to the original URL and marks opened", async () => {
    const { send, link } = await seed();
    const token = signToken({ k: "c", s: send.id, l: link.id });
    const r = await clickRoute(req(`/t/c/${token}`), ctx(token));
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe("https://shop.example.com/teas?a=1&b=2&utm_source=inboxmill&utm_medium=email&utm_campaign=c");
    const row = await sendRow(send.id);
    expect(row.firstClickedAt).toBeInstanceOf(Date);
    expect(row.firstOpenedAt).toBeInstanceOf(Date);
    expect(await eventKinds()).toEqual(["click"]);
  });

  it("a link from another campaign is refused", async () => {
    const { send } = await seed();
    const other = await createCampaign("Other");
    const [foreign] = await db.insert(links).values({ campaignId: other.id, url: "https://evil.example.com/" }).returning();
    const token = signToken({ k: "c", s: send.id, l: foreign.id });
    const r = await clickRoute(req(`/t/c/${token}`), ctx(token));
    expect(r.status).toBe(404);
    expect(await r.text()).toContain("This link is no longer valid.");
    expect(await eventKinds()).toEqual([]);
  });

  it("an altered click token is refused and records nothing", async () => {
    const { send, link } = await seed();
    const token = signToken({ k: "c", s: send.id, l: link.id });
    const bad = token.slice(0, -2) + (token.endsWith("aa") ? "bb" : "aa");
    const r = await clickRoute(req(`/t/c/${bad}`), ctx(bad));
    expect(r.status).toBe(404);
    // an open token cannot be used as a click token
    const open = signToken({ k: "o", s: send.id });
    expect((await clickRoute(req(`/t/c/${open}`), ctx(open))).status).toBe(404);
    expect(await eventKinds()).toEqual([]);
    expect((await sendRow(send.id)).firstClickedAt).toBeNull();
  });

  it("opening the unsubscribe page changes nothing", async () => {
    const { send, contact } = await seed();
    const token = signToken({ k: "u", s: send.id });
    await UnsubscribePage({ params: Promise.resolve({ token }), searchParams: Promise.resolve({}) });
    expect((await contactRow(contact.id)).status).toBe("subscribed");
    expect(await db.select().from(suppressions)).toHaveLength(0);
    expect(await eventKinds()).toEqual([]);
  });

  it("one-click unsubscribe twice: unsubscribed, one suppression row, 200 both times", async () => {
    const { send, contact, campaign } = await seed();
    const token = signToken({ k: "u", s: send.id });
    for (let i = 0; i < 2; i++) {
      const r = await oneClick(req(`/api/unsubscribe/${token}`, { method: "POST", body: "List-Unsubscribe=One-Click" }), ctx(token));
      expect(r.status).toBe(200);
      expect(await r.text()).toBe("");
    }
    expect((await contactRow(contact.id)).status).toBe("unsubscribed");
    const sup = await db.select().from(suppressions);
    expect(sup).toHaveLength(1);
    expect(sup[0]).toMatchObject({ email: "ana@example.com", reason: "unsubscribed", campaignId: campaign.id });
    expect(await eventKinds()).toEqual(["unsubscribe"]);
  });

  it("one-click with a bad token is refused", async () => {
    const { send, contact } = await seed();
    const open = signToken({ k: "o", s: send.id });
    expect((await oneClick(req(`/api/unsubscribe/${open}`, { method: "POST" }), ctx(open))).status).toBe(404);
    expect((await contactRow(contact.id)).status).toBe("subscribed");
  });
});

describe("SES notifications", () => {
  beforeEach(resetDb);
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const cert = publicKey.export({ type: "spki", format: "pem" }).toString();
  const fetchCert = async () => cert;
  const CERT_URL = "https://sns.eu-west-1.amazonaws.com/SimpleNotificationService-abc.pem";

  function signed(partial: Partial<SnsMessage>, key = privateKey): SnsMessage {
    const msg = {
      Type: "Notification",
      MessageId: "sns-1",
      TopicArn: "arn:aws:sns:eu-west-1:123456789012:ses-events",
      Timestamp: "2026-12-06T10:00:00.000Z",
      SignatureVersion: "2",
      SigningCertURL: CERT_URL,
      Message: "{}",
      ...partial,
    } as SnsMessage;
    msg.Signature = createSign("RSA-SHA256").update(snsStringToSign(msg)).sign(key, "base64");
    return msg;
  }
  const bounce = (type: "Permanent" | "Transient", email = "ana@example.com") =>
    JSON.stringify({ eventType: "Bounce", mail: { messageId: "ses-msg-1" }, bounce: { bounceType: type, bouncedRecipients: [{ emailAddress: email }] } });
  const complaint = () => JSON.stringify({ notificationType: "Complaint", mail: { messageId: "ses-msg-1" }, complaint: { complainedRecipients: [{ emailAddress: "ana@example.com" }] } });
  const connectSes = () => saveProvider({ kind: "ses", region: "eu-west-1", accessKeyId: "AKIAEXAMPLEEXAMPLE", secretAccessKey: "test-only", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 10 });

  it("verifies a good signature and refuses a wrong key or foreign certificate host", async () => {
    expect(await verifySnsMessage(signed({}), fetchCert)).toBe(true);
    const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
    expect(await verifySnsMessage(signed({}, other), fetchCert)).toBe(false);
    let fetched = false;
    const spy = async () => ((fetched = true), cert);
    expect(await verifySnsMessage(signed({ SigningCertURL: "https://sns.eu-west-1.amazonaws.com.evil.example.com/x.pem" }), spy)).toBe(false);
    expect(await verifySnsMessage(signed({ SigningCertURL: "http://sns.eu-west-1.amazonaws.com/x.pem" }), spy)).toBe(false);
    expect(fetched).toBe(false);
  });

  it("permanent bounce marks the contact and the send row bounced", async () => {
    await connectSes();
    const { contact, send } = await seed();
    const r = await handleSns(signed({ Message: bounce("Permanent") }), { fetchCert, fetchUrl: async () => {} });
    expect(r.status).toBe(200);
    expect((await contactRow(contact.id)).status).toBe("bounced");
    expect((await sendRow(send.id)).status).toBe("bounced");
    expect((await db.select().from(suppressions))[0]).toMatchObject({ email: "ana@example.com", reason: "bounced" });
    expect(await eventKinds()).toEqual(["bounce"]);
    const p = await getActiveProviderRow();
    expect(p?.lastNotificationAt).toBeInstanceOf(Date);
  });

  it("transient bounce is only recorded", async () => {
    const { contact, send } = await seed();
    await handleSns(signed({ Message: bounce("Transient") }), { fetchCert, fetchUrl: async () => {} });
    expect((await contactRow(contact.id)).status).toBe("subscribed");
    expect((await sendRow(send.id)).status).toBe("sent");
    expect(await eventKinds()).toEqual(["bounce"]);
  });

  it("complaint marks the contact complained", async () => {
    const { contact, send } = await seed();
    await handleSns(signed({ Message: complaint() }), { fetchCert, fetchUrl: async () => {} });
    expect((await contactRow(contact.id)).status).toBe("complained");
    expect((await sendRow(send.id)).status).toBe("complained");
  });

  it("a bounce for a message we never sent changes nothing", async () => {
    const { contact } = await seed();
    const forged = JSON.stringify({ eventType: "Bounce", mail: { messageId: "not-ours" }, bounce: { bounceType: "Permanent", bouncedRecipients: [{ emailAddress: "ana@example.com" }] } });
    await handleSns(signed({ Message: forged }), { fetchCert, fetchUrl: async () => {} });
    expect((await contactRow(contact.id)).status).toBe("subscribed");
    expect(await eventKinds()).toEqual([]);
  });

  it("a bad signature gets 403 and nothing changes", async () => {
    const { contact } = await seed();
    const msg = signed({ Message: bounce("Permanent") });
    msg.Message = bounce("Permanent", "someone-else@example.com");
    const r = await handleSns({ ...msg, Message: bounce("Permanent") , Signature: "AAAA" }, { fetchCert, fetchUrl: async () => {} });
    expect(r.status).toBe(403);
    expect((await contactRow(contact.id)).status).toBe("subscribed");
    expect(await eventKinds()).toEqual([]);
  });

  it("confirms a subscription only on an Amazon host", async () => {
    const fetched: string[] = [];
    const fetchUrl = async (u: string) => void fetched.push(u);
    const good = "https://sns.eu-west-1.amazonaws.com/?Action=ConfirmSubscription&Token=abc";
    await handleSns(signed({ Type: "SubscriptionConfirmation", Token: "abc", SubscribeURL: good, Message: "confirm" }), { fetchCert, fetchUrl });
    expect(fetched).toEqual([good]);
    const r = await handleSns(signed({ Type: "SubscriptionConfirmation", Token: "abc", SubscribeURL: "https://evil.example.com/steal", Message: "confirm" }), { fetchCert, fetchUrl });
    expect(r.status).toBe(400);
    await handleSns(signed({ Type: "SubscriptionConfirmation", Token: "abc", SubscribeURL: "https://amazonaws.com.evil.example.com/x", Message: "confirm" }), { fetchCert, fetchUrl });
    expect(fetched).toEqual([good]);
  });
});

describe("one-click unsubscribe address opened in a browser", () => {
  it("sends the person to the unsubscribe page and changes nothing", async () => {
    const { GET } = await import("@/app/api/unsubscribe/[token]/route");
    const token = signToken({ k: "u", s: "11111111-1111-4111-8111-111111111111" });
    const res = await GET(new Request(`http://localhost:3999/api/unsubscribe/${token}`), { params: Promise.resolve({ token }) });
    expect([302, 303, 307]).toContain(res.status);
    expect(res.headers.get("location")).toMatch(new RegExp(`/u/${token}$`));
    expect(await db.select().from(suppressions)).toHaveLength(0);
    const bad = await GET(new Request("http://localhost:3999/api/unsubscribe/nope"), { params: Promise.resolve({ token: "nope" }) });
    expect(bad.status).toBe(404);
  });
});
