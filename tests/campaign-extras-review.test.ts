// What the review of the campaign extras found: each test failed before its fix.
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, eq, isNotNull } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, contacts, sends } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact, makeContacts } from "./helpers/factory";
import { startFakeSmtp } from "./helpers/smtp";
import { startFakeTwilio, TWILIO_SID, TWILIO_TOKEN } from "./helpers/twilio";
import { saveProvider } from "@/lib/providers";
import { saveTextSettings, setQuietZone } from "@/lib/channels/settings";
import { setChannelConsent, setPhone } from "@/lib/channels/consent";
import { createCampaign, getCampaign, updateCampaign } from "@/lib/campaigns/service";
import { runCampaign, startCampaign } from "@/lib/campaigns/send";
import { campaignWords } from "@/lib/campaigns/approval";
import { addTopic, savePreferences } from "@/lib/contacts/topics";
import { personalFields } from "@/lib/email/merge";
import { stopBoss } from "@/lib/queue";

const NOON = new Date("2026-12-09T12:00:00Z");
const ab = { subjectB: "B for {{fields.city}}", previewTextB: "", testPercent: 20, waitHours: 4, metric: "opens" as "opens" | "clicks" };

describe("campaign extras, after review", () => {
  let smtp: Awaited<ReturnType<typeof startFakeSmtp>>;
  let twilio: Awaited<ReturnType<typeof startFakeTwilio>>;
  beforeEach(async () => {
    await resetDb();
    smtp = await startFakeSmtp();
    twilio = await startFakeTwilio();
    process.env.TWILIO_API_BASE = twilio.url;
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "test-only", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
    await saveTextSettings({ accountSid: TWILIO_SID, authToken: TWILIO_TOKEN, smsFrom: "+15005550006", whatsappFrom: "" });
    await setQuietZone("UTC");
  });
  afterEach(async () => {
    delete process.env.TWILIO_API_BASE;
    await smtp.stop();
    await twilio.stop();
  });
  afterAll(() => stopBoss());
  const run = (id: string) => runCampaign(id, { sleep: async () => {}, now: () => NOON });
  async function texter(email: string, phone: string) {
    const c = await makeContact({ email });
    await setPhone(c.id, phone);
    await setChannelConsent(c.id, "sms", true);
    return c;
  }

  it("what the owner approves includes the SMS text and subject B, with their personal fields", async () => {
    const sms = await updateCampaign((await createCampaign("Text", "sms")).id, { text: "Hi {{first_name}}, from {{fields.shop}}" });
    const w = await campaignWords(sms);
    expect(w.text).toBe("Hi {{first_name}}, from {{fields.shop}}");
    expect(personalFields(w.subject, w.html).used).toEqual(["fields.shop", "first_name"]);
    const email = await updateCampaign((await createCampaign("Mail")).id, { subject: "A", abTest: ab });
    const e = await campaignWords(email);
    expect(e.subjectB).toBe("B for {{fields.city}}");
    expect(personalFields(e.subject, e.html).used).toContain("fields.city");
  });

  it("two contacts with one phone number get one text", async () => {
    await texter("pat@example.com", "+353861111111");
    await texter("pat.work@example.com", "+353861111111");
    const c = await updateCampaign((await createCampaign("Sale", "sms")).id, { text: "Sale" });
    expect(await startCampaign(c.id)).toEqual({ ok: true, recipients: 1 });
    await run(c.id);
    expect(twilio.state.messages).toHaveLength(1);
  });

  it("someone who drops the topic after the list was fixed does not get it", async () => {
    const t = await addTopic({ name: "Offers" });
    if (!t.ok) throw new Error("setup");
    const pat = await makeContact({ email: "pat@example.com" });
    await makeContact({ email: "sam@example.com" });
    const email = await updateCampaign((await createCampaign("Sale")).id, { subject: "Sale", topicId: t.topic.id });
    await startCampaign(email.id);
    await savePreferences(pat.id, []);
    await run(email.id);
    expect(smtp.messages.map((m) => m.to)).toEqual(["sam@example.com"]);

    const kim = await texter("kim@example.com", "+353862222222");
    const text = await updateCampaign((await createCampaign("Text", "sms")).id, { text: "Sale", topicId: t.topic.id });
    await startCampaign(text.id);
    await savePreferences(kim.id, []);
    await run(text.id);
    expect(twilio.state.messages).toHaveLength(0);
  });

  it("when Twilio keeps failing, the text campaign stops and keeps everyone for later", async () => {
    for (let i = 0; i < 12; i++) await texter(`p${i}@example.com`, `+3538600000${String(i).padStart(2, "0")}`);
    const c = await updateCampaign((await createCampaign("Sale", "sms")).id, { text: "Sale" });
    await startCampaign(c.id);
    twilio.state.fail = { status: 503, code: 20500, message: "Service unavailable" };
    await run(c.id);
    const after = (await getCampaign(c.id))!;
    expect(after.status).toBe("paused");
    expect(after.pauseReason).toMatch(/failures in a row/);
    const rows = await db.select({ status: sends.status }).from(sends).where(eq(sends.campaignId, c.id));
    expect(rows.filter((r) => r.status === "failed")).toHaveLength(0);
    expect(rows.every((r) => r.status === "queued")).toBe(true);
  });

  it("an A/B test added after an approved, fixed list still gets its test group", async () => {
    await makeContacts(30);
    const c = await updateCampaign((await createCampaign("Teas")).id, { subject: "A" });
    // As an approval for later does: the list is written at once.
    expect(await startCampaign(c.id, { at: new Date(Date.now() + 3600_000), fixRecipientsNow: true })).toMatchObject({ ok: true });
    await updateCampaign(c.id, { abTest: ab });
    await db.update(campaigns).set({ scheduledAt: new Date(Date.now() - 1000) }).where(eq(campaigns.id, c.id));
    await run(c.id);
    expect((await db.select().from(sends).where(and(eq(sends.campaignId, c.id), isNotNull(sends.variant)))).length).toBe(6);
    expect(smtp.messages).toHaveLength(6);
  });

  it("a flow email cannot have an A/B test or a topic", async () => {
    const c = await createCampaign("Welcome");
    const { flows } = await import("@/db/schema");
    const [f] = await db.insert(flows).values({ name: "Welcome", trigger: { type: "signup" } }).returning();
    await db.update(campaigns).set({ flowId: f.id }).where(eq(campaigns.id, c.id));
    await expect(updateCampaign(c.id, { abTest: ab })).rejects.toThrow("A flow email cannot have an A/B test.");
    const t = await addTopic({ name: "Offers" });
    if (!t.ok) throw new Error("setup");
    await expect(updateCampaign(c.id, { topicId: t.topic.id })).rejects.toThrow("A flow email cannot have a topic.");
    expect((await db.select().from(contacts)).length).toBe(0);
  });
});
