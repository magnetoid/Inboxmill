import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { contacts, sends } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { startFakeTwilio, TWILIO_SID, TWILIO_TOKEN } from "./helpers/twilio";
import { saveTextSettings, setQuietZone } from "@/lib/channels/settings";
import { setChannelConsent, setPhone } from "@/lib/channels/consent";
import { setStatus } from "@/lib/contacts/service";
import { createCampaign, getCampaign, sendTextTest, updateCampaign } from "@/lib/campaigns/service";
import { runCampaign, startCampaign } from "@/lib/campaigns/send";
import { countCampaignRecipients } from "@/lib/campaigns/audience";
import { stopBoss } from "@/lib/queue";

type Twilio = Awaited<ReturnType<typeof startFakeTwilio>>;
const NOON = new Date("2026-12-09T12:00:00Z");
const NIGHT = new Date("2026-12-09T23:30:00Z");

async function person(email: string, phone: string | null, consent: { sms?: boolean; whatsapp?: boolean } = {}) {
  const c = await makeContact({ email, firstName: email.split("@")[0] });
  if (phone) await setPhone(c.id, phone);
  if (consent.sms) await setChannelConsent(c.id, "sms", true);
  if (consent.whatsapp) await setChannelConsent(c.id, "whatsapp", true);
  return c;
}

describe("SMS and WhatsApp campaigns", () => {
  let twilio: Twilio;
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
  afterAll(() => stopBoss());

  const run = (id: string, now = NOON) => runCampaign(id, { sleep: async () => {}, now: () => now });

  it("go only to people with a number who agreed to that channel, personalised", async () => {
    await person("pat@example.com", "+353861111111", { sms: true });
    await person("sam@example.com", "+353862222222", { whatsapp: true });
    await person("kim@example.com", "+353863333333");
    await person("lee@example.com", null);
    const unsub = await person("ann@example.com", "+353864444444", { sms: true });
    await setStatus(unsub.id, "unsubscribed");
    const gone = await person("bob@example.com", "+353865555555", { sms: true });
    await setStatus(gone.id, "complained");

    const c = await updateCampaign((await createCampaign("Flash sale", "sms")).id, { text: "Hi {{first_name|there}}, 20% off today." });
    expect(c.channel).toBe("sms");
    // Unsubscribing from email does not take back consent to texts; a complaint does.
    expect(await countCampaignRecipients(c)).toBe(2);
    expect(await startCampaign(c.id)).toEqual({ ok: true, recipients: 2 });
    await run(c.id);
    expect(twilio.state.messages.map((m) => [m.To, m.From, m.Body]).sort()).toEqual([
      ["+353861111111", "+15005550006", "Hi pat, 20% off today."],
      ["+353864444444", "+15005550006", "Hi ann, 20% off today."],
    ]);
    expect((await getCampaign(c.id))!.status).toBe("sent");
    const rows = await db.select().from(sends).where(eq(sends.campaignId, c.id));
    expect(rows.every((r) => r.status === "sent" && r.providerMessageId?.startsWith("SM"))).toBe(true);
  });

  it("WhatsApp goes from the WhatsApp number", async () => {
    await person("sam@example.com", "+353862222222", { whatsapp: true });
    const c = await updateCampaign((await createCampaign("News", "whatsapp")).id, { text: "News" });
    await startCampaign(c.id);
    await run(c.id);
    expect(twilio.state.messages.map((m) => [m.To, m.From])).toEqual([["whatsapp:+353862222222", "whatsapp:+15005550009"]]);
  });

  it("waits for morning during quiet hours", async () => {
    await person("pat@example.com", "+353861111111", { sms: true });
    const c = await updateCampaign((await createCampaign("Late", "sms")).id, { text: "Hello" });
    await startCampaign(c.id);
    await run(c.id, NIGHT);
    expect(twilio.state.messages).toHaveLength(0);
    expect((await getCampaign(c.id))!.status).toBe("sending");
    await run(c.id, NOON);
    expect(twilio.state.messages).toHaveLength(1);
  });

  it("a STOP reply takes the consent back, and someone who withdrew meanwhile is skipped", async () => {
    const pat = await person("pat@example.com", "+353861111111", { sms: true });
    const sam = await person("sam@example.com", "+353862222222", { sms: true });
    const c = await updateCampaign((await createCampaign("Sale", "sms")).id, { text: "Sale" });
    await startCampaign(c.id);
    await setChannelConsent(sam.id, "sms", false);
    twilio.state.fail = { status: 400, code: 21610, message: "Attempt to send to unsubscribed recipient" };
    await run(c.id);
    const [p] = await db.select().from(contacts).where(eq(contacts.id, pat.id));
    expect(p.smsConsentAt).toBeNull();
    const rows = await db.select({ email: sends.email, status: sends.status }).from(sends).where(eq(sends.campaignId, c.id));
    expect(rows.sort((a, b) => a.email.localeCompare(b.email))).toEqual([
      { email: "pat@example.com", status: "failed" },
      { email: "sam@example.com", status: "skipped" },
    ]);
  });

  it("stops and says why when Twilio refuses the account", async () => {
    await person("pat@example.com", "+353861111111", { sms: true });
    const c = await updateCampaign((await createCampaign("Sale", "sms")).id, { text: "Sale" });
    await startCampaign(c.id);
    twilio.state.fail = { status: 401, code: 20003, message: "Authenticate" };
    await run(c.id);
    const after = (await getCampaign(c.id))!;
    expect(after.status).toBe("paused");
    expect(after.pauseReason).toContain("Twilio refused");
    expect((await db.select().from(sends).where(eq(sends.campaignId, c.id)))[0].status).toBe("queued");
  });

  it("needs a message, Twilio and the right sender number before it can start", async () => {
    await person("pat@example.com", "+353861111111", { sms: true });
    const empty = await createCampaign("Empty", "sms");
    expect(await startCampaign(empty.id)).toEqual({ ok: false, error: "Write the message first." });
    await saveTextSettings({ accountSid: TWILIO_SID, authToken: "", smsFrom: "", whatsappFrom: "+15005550009" });
    const c = await updateCampaign((await createCampaign("Sale", "sms")).id, { text: "Sale" });
    expect(await startCampaign(c.id)).toEqual({ ok: false, error: "Add an SMS sender number in Settings first." });
  });

  it("a test goes to the number the owner types, with sample personal fields", async () => {
    const c = await updateCampaign((await createCampaign("Sale", "sms")).id, { text: "Hi {{first_name|there}}" });
    expect(await sendTextTest(c.id, "+353 86 999 9999")).toEqual({ ok: true, to: "+353869999999" });
    expect(twilio.state.messages.at(-1)).toMatchObject({ To: "+353869999999", Body: "[Test] Hi Alex" });
    expect(await sendTextTest(c.id, "12")).toEqual({ ok: false, error: "Enter the number with its country code, for example +353 86 123 4567." });
    expect(await db.select().from(sends)).toHaveLength(0);
  });
});
