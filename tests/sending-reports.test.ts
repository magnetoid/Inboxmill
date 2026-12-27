import { createHmac } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { contacts, events, links, sends } from "@/db/schema";
import { signToken } from "@/lib/crypto";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { startFakeTwilio, TWILIO_SID, TWILIO_TOKEN } from "./helpers/twilio";
import { saveTextSettings, setQuietZone } from "@/lib/channels/settings";
import { setChannelConsent, setPhone } from "@/lib/channels/consent";
import { deleteContact } from "@/lib/contacts/service";
import { createCampaign, getCampaign, updateCampaign } from "@/lib/campaigns/service";
import { recoverStuckSends, runCampaign, startCampaign } from "@/lib/campaigns/send";
import { campaignStats } from "@/lib/campaigns/stats";
import { showMessage } from "@/lib/campaigns/messages";
import { catalogFor } from "@/lib/i18n/server";
import { makeT } from "@/lib/i18n/translate";
import { MAX_EVENTS } from "@/lib/campaigns/events";
import { readReports } from "@/lib/providers/hooks";
import { allowIp, resetSiteLimits, TRACK_PER_MINUTE } from "@/lib/site/limit";
import { stopBoss } from "@/lib/queue";
import { POST as twilioHook } from "@/app/api/webhooks/twilio/route";
import { GET as openRoute } from "@/app/t/o/[token]/route";
import { GET as clickRoute } from "@/app/t/c/[token]/route";

afterAll(stopBoss);

describe("Twilio's delivery report about a campaign text", () => {
  let twilio: Awaited<ReturnType<typeof startFakeTwilio>>;
  beforeEach(async () => {
    await resetDb();
    twilio = await startFakeTwilio();
    process.env.TWILIO_API_BASE = twilio.url;
    await saveTextSettings({ accountSid: TWILIO_SID, authToken: TWILIO_TOKEN, smsFrom: "+15005550006", whatsappFrom: "+15005550009" });
    await setQuietZone("UTC");
  });
  afterEach(async () => {
    delete process.env.TWILIO_API_BASE;
    await twilio.stop();
  });

  async function person(email: string, phone: string) {
    const c = await makeContact({ email });
    await setPhone(c.id, phone);
    await setChannelConsent(c.id, "sms", true);
    await setChannelConsent(c.id, "whatsapp", true);
    return c;
  }
  async function sent(channel: "sms" | "whatsapp") {
    const c = await updateCampaign((await createCampaign("Sale", channel)).id, { text: "Sale" });
    await startCampaign(c.id);
    await runCampaign(c.id, { sleep: async () => {}, now: () => new Date("2026-12-09T12:00:00Z") });
    expect((await getCampaign(c.id))!.status).toBe("sent");
    return c;
  }
  const report = (params: Record<string, string>) => {
    const url = "http://localhost:3999/api/webhooks/twilio";
    const data = Object.keys(params).sort().reduce((acc, k) => acc + k + params[k], url);
    const sig = createHmac("sha1", TWILIO_TOKEN).update(data).digest("base64");
    return twilioHook(new Request(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": sig }, body: new URLSearchParams(params).toString() }));
  };
  const to = async (campaignId: string, email: string) => (await db.select().from(sends).where(and(eq(sends.campaignId, campaignId), eq(sends.email, email))))[0];
  const consent = async (id: string) => (await db.select({ sms: contacts.smsConsentAt, whatsapp: contacts.whatsappConsentAt }).from(contacts).where(eq(contacts.id, id)))[0];

  it("marks it as failed with the code, and the ended campaign stays ended", async () => {
    const pat = await person("pat@example.com", "+353861111111");
    await person("sam@example.com", "+353862222222");
    const c = await sent("sms");
    const before = await getCampaign(c.id);
    const row = await to(c.id, "pat@example.com");
    expect((await report({ MessageSid: row.providerMessageId!, MessageStatus: "delivered", To: "+353861111111" })).status).toBe(200);
    expect(await campaignStats(c.id)).toMatchObject({ sent: 2, failed: 0 });
    expect((await report({ MessageSid: row.providerMessageId!, MessageStatus: "undelivered", ErrorCode: "30003", To: "+353861111111" })).status).toBe(200);
    expect(await to(c.id, "pat@example.com")).toMatchObject({ status: "failed", error: "Not delivered (30003)." });
    expect(await campaignStats(c.id)).toMatchObject({ recipients: 2, sent: 1, delivered: 1, failed: 1 });
    expect((await consent(pat.id)).sms).not.toBeNull();
    await recoverStuckSends();
    expect(await getCampaign(c.id)).toEqual(before);
    expect(twilio.state.messages).toHaveLength(2);
  });

  it("is shown in the reader's language", () => {
    const t = makeT("de", catalogFor("de"));
    expect([showMessage(t, "Not delivered (30003)."), showMessage(t, "Not delivered.")]).toEqual(["Nicht zugestellt (30003).", "Nicht zugestellt."]);
  });

  it("takes consent for that channel back when Twilio says they replied STOP", async () => {
    const pat = await person("pat@example.com", "+353861111111");
    const c = await sent("whatsapp");
    await report({ MessageSid: (await to(c.id, "pat@example.com")).providerMessageId!, MessageStatus: "failed", ErrorCode: "21610", To: "whatsapp:+353861111111" });
    expect(await to(c.id, "pat@example.com")).toMatchObject({ status: "failed", error: "Not delivered (21610)." });
    expect(await consent(pat.id)).toMatchObject({ whatsapp: null, sms: expect.any(Date) });
  });

  it("counts for the number, also when its contact was deleted meanwhile", async () => {
    const pat = await person("pat@example.com", "+353861111111");
    const c = await sent("sms");
    const id = (await to(c.id, "pat@example.com")).providerMessageId!;
    await deleteContact(pat.id);
    const other = await person("other@example.com", "+353861111111");
    await report({ MessageSid: id, MessageStatus: "failed", ErrorCode: "21610", To: "+353861111111" });
    expect((await db.select().from(sends).where(eq(sends.campaignId, c.id)))[0]).toMatchObject({ status: "failed" });
    expect((await consent(other.id)).sms).toBeNull();
  });

  it("leaves alone what is not a sent text", async () => {
    const pat = await person("pat@example.com", "+353861111111");
    const c = await sent("sms");
    const row = await to(c.id, "pat@example.com");
    await db.update(sends).set({ status: "skipped" }).where(eq(sends.id, row.id));
    await report({ MessageSid: row.providerMessageId!, MessageStatus: "failed", ErrorCode: "30003", To: "+353861111111" });
    expect((await to(c.id, "pat@example.com")).status).toBe("skipped");
    const mail = await createCampaign("Mail");
    await db.insert(sends).values({ campaignId: mail.id, contactId: pat.id, email: "pat@example.com", status: "sent", providerMessageId: "SMmail" });
    await report({ MessageSid: "SMmail", MessageStatus: "failed", ErrorCode: "21610", To: "+353861111111" });
    expect((await to(mail.id, "pat@example.com")).status).toBe("sent");
    expect((await consent(pat.id)).sms).not.toBeNull();
  });
});

describe("opens and clicks asked for again and again", () => {
  beforeEach(async () => {
    await resetDb();
    resetSiteLimits();
  });
  afterAll(resetSiteLimits);

  async function seed(email = "ana@example.com") {
    const contact = await makeContact({ email });
    const campaign = await createCampaign("C");
    const made = await db.insert(links).values(["https://example.com/a", "https://example.com/b"].map((url) => ({ campaignId: campaign.id, url }))).returning();
    const [send] = await db.insert(sends).values({ campaignId: campaign.id, contactId: contact.id, email, status: "sent", sentAt: new Date(Date.now() - 60_000) }).returning();
    return { send, a: made.find((l) => l.url.endsWith("/a"))!, b: made.find((l) => l.url.endsWith("/b"))! };
  }
  const from = (ip: string) => new Request("http://localhost:3999/t", { headers: { "x-forwarded-for": ip } });
  const open = (sendId: string, ip = "10.0.0.1") => openRoute(from(ip), { params: Promise.resolve({ token: signToken({ k: "o", s: sendId }) }) });
  const click = (sendId: string, linkId: string, ip = "10.0.0.1") => clickRoute(from(ip), { params: Promise.resolve({ token: signToken({ k: "c", s: sendId, l: linkId }) }) });
  const kept = async (sendId: string, kind: "open" | "click") => db.select().from(events).where(and(eq(events.sendId, sendId), eq(events.kind, kind)));
  const old = (sendId: string) => db.update(events).set({ createdAt: new Date(Date.now() - 86_400_000) }).where(eq(events.sendId, sendId));

  it("keeps so many opens of one email, always answers, and still knows when the last one was", async () => {
    const { send } = await seed();
    // Many addresses, so that only the limit of the email itself is at work.
    for (let i = 0; i < MAX_EVENTS + 10; i++) expect((await open(send.id, `10.0.1.${i}`)).headers.get("content-type")).toBe("image/gif");
    expect(await kept(send.id, "open")).toHaveLength(MAX_EVENTS);
    await old(send.id);
    await open(send.id);
    const rows = await kept(send.id, "open");
    expect(rows).toHaveLength(MAX_EVENTS);
    expect(rows.filter((r) => r.createdAt.getTime() > Date.now() - 60_000)).toHaveLength(1);
  });

  it("keeps so many clicks, never loses the first on another link, and always sends the person on", async () => {
    const { send, a, b } = await seed();
    for (let i = 0; i < MAX_EVENTS + 10; i++) expect((await click(send.id, a.id, `10.0.2.${i}`)).status).toBe(302);
    expect(await kept(send.id, "click")).toHaveLength(MAX_EVENTS);
    // Opens have a limit of their own.
    await open(send.id);
    expect(await kept(send.id, "open")).toHaveLength(1);
    for (let i = 0; i < 3; i++) expect((await click(send.id, b.id)).headers.get("location")).toContain("https://example.com/b");
    expect((await kept(send.id, "click")).filter((e) => e.linkId === b.id)).toHaveLength(1);
  });

  it("a busy address, such as a mail service's, still counts the first open and click of each email", async () => {
    const first = await seed();
    // Everything this address may ask for in a minute, but for two.
    for (let i = 0; i < TRACK_PER_MINUTE - 2; i++) allowIp("track", "10.0.0.1", TRACK_PER_MINUTE);
    for (let i = 0; i < 6; i++) await open(first.send.id);
    expect(await kept(first.send.id, "open")).toHaveLength(2);
    const next = await seed("bo@example.com");
    for (let i = 0; i < 3; i++) {
      expect((await open(next.send.id)).status).toBe(200);
      expect((await click(next.send.id, next.a.id)).status).toBe(302);
    }
    expect([(await kept(next.send.id, "open")).length, (await kept(next.send.id, "click")).length]).toEqual([1, 1]);
    const [row] = await db.select().from(sends).where(eq(sends.id, next.send.id));
    expect(row).toMatchObject({ firstOpenedAt: expect.any(Date), firstClickedAt: expect.any(Date) });
  });
});

describe("Postmark's bounces", () => {
  const read = (type: string, inactive?: boolean) => readReports("postmark", { RecordType: "Bounce", ID: 1, Type: type, MessageID: "m", Email: "ana@example.com", ...(inactive === undefined ? {} : { Inactive: inactive }) }, new Headers())[0].permanent;

  it("a block of the sender or the content is not a dead address, unless Postmark stopped sending to it", () => {
    for (const type of ["Blocked", "SpamNotification"]) {
      expect(read(type, false)).toBe(false);
      expect(read(type)).toBe(false);
      expect(read(type, true)).toBe(true);
    }
    for (const type of ["HardBounce", "BadEmailAddress", "ManuallyDeactivated"]) expect(read(type, false)).toBe(true);
    expect(read("SoftBounce", false)).toBe(false);
  });
});
