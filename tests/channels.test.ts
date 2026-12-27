import { createHmac } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { contacts, flowRuns, messages } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { startFakeTwilio, TWILIO_SID, TWILIO_TOKEN } from "./helpers/twilio";
import { deleteContact, getContact, upsertContact } from "@/lib/contacts/service";
import { normalizePhone, setChannelConsent, setPhone } from "@/lib/channels/consent";
import { getTextSettings, saveTextSettings, sendTestText, setQuietZone } from "@/lib/channels/settings";
import { createFlow, setFlowStatus, updateFlow } from "@/lib/flows/service";
import { advanceFlows } from "@/lib/flows/engine";
import { POST as twilioHook } from "@/app/api/webhooks/twilio/route";
import { stopBoss } from "@/lib/queue";
import { createImport, guessMapping, parseCsvHeader, runImport } from "@/lib/contacts/import";
import { createKey } from "@/lib/mcp/keys";
import { call, connect } from "./helpers/mcp";

type Twilio = Awaited<ReturnType<typeof startFakeTwilio>>;
// Far ahead on purpose: people enter a flow at the real time, so a date that has passed would never be due.
const NOON = new Date("2099-12-07T12:00:00Z");
const NIGHT = new Date("2099-12-07T23:30:00Z");

describe("text messages and consent", () => {
  let twilio: Twilio;
  beforeEach(async () => {
    await resetDb();
    twilio = await startFakeTwilio();
    process.env.TWILIO_API_BASE = twilio.url;
    expect(await saveTextSettings({ accountSid: TWILIO_SID, authToken: TWILIO_TOKEN, smsFrom: "+15005550006", whatsappFrom: "+15005550009" })).toEqual({ ok: true });
  });
  afterEach(async () => {
    delete process.env.TWILIO_API_BASE;
    await twilio.stop();
  });
  afterAll(stopBoss);

  async function textFlow(type: "sms" | "whatsapp" = "sms") {
    const f = await createFlow({ name: "Hello", trigger: { type: "tag_added", tag: "texts" } });
    await updateFlow(f.id, { steps: [{ type, text: "Hi {{first_name|there}}, your tea is waiting." }] });
    expect(await setFlowStatus(f.id, "live")).toEqual({ ok: true });
    return f.id;
  }
  const withPhone = async (email: string, phone: string, consent: ("sms" | "whatsapp")[]) => {
    const c = await makeContact({ email, firstName: "Mia" });
    expect(await setPhone(c.id, phone)).toMatchObject({ ok: true });
    for (const ch of consent) await setChannelConsent(c.id, ch, true);
    return c;
  };
  const start = (id: string) => upsertContact({ email: id, tags: ["texts"] });

  it("accepts only full international numbers", () => {
    expect(normalizePhone("+353 (86) 123-4567")).toBe("+353861234567");
    expect(normalizePhone("00353861234567")).toBe("+353861234567");
    for (const bad of ["0861234567", "+12", "+353 86 CALL ME", "", "+1234567890123456789"]) expect(normalizePhone(bad)).toBeNull();
  });

  it("keeps the Twilio token unreadable and refuses a wrong one", async () => {
    const s = (await getTextSettings())!;
    expect(s).toMatchObject({ accountSid: TWILIO_SID, smsFrom: "+15005550006", whatsappFrom: "+15005550009" });
    expect(JSON.stringify(s)).not.toContain(TWILIO_TOKEN);
    expect(JSON.stringify(await db.execute("select * from settings"))).not.toContain(TWILIO_TOKEN);
    expect(await saveTextSettings({ accountSid: TWILIO_SID, authToken: "", smsFrom: "+15005550007", whatsappFrom: "" })).toEqual({ ok: true }); // an empty token keeps the saved one
    expect(await sendTestText("sms", "+15005550001")).toEqual({ ok: true });
    expect(twilio.state.messages.at(-1)).toMatchObject({ From: "+15005550007", To: "+15005550001" });
    expect(await sendTestText("whatsapp", "+15005550001")).toEqual({ ok: false, error: "Enter a WhatsApp sender number first." });
    expect(await saveTextSettings({ accountSid: TWILIO_SID, authToken: "x", smsFrom: "5550007", whatsappFrom: "" })).toEqual({ ok: false, error: "Enter the SMS sender number with its country code, for example +15005550006." });
  });

  it("sends an SMS step only to people with a phone number who agreed to SMS", async () => {
    await textFlow();
    await withPhone("yes@example.com", "+353861111111", ["sms"]);
    await withPhone("whatsapp-only@example.com", "+353862222222", ["whatsapp"]);
    await makeContact({ email: "no-phone@example.com" });
    for (const e of ["yes@example.com", "whatsapp-only@example.com", "no-phone@example.com"]) await start(e);
    await advanceFlows(NOON);
    expect(twilio.state.messages).toEqual([expect.objectContaining({ To: "+353861111111", From: "+15005550006", Body: "Hi Mia, your tea is waiting.", StatusCallback: "http://localhost:3999/api/webhooks/twilio" })]);
    expect((await db.select().from(messages)).map((m) => [m.channel, m.status, m.to])).toEqual([["sms", "sent", "+353861111111"]]);
    expect((await db.select().from(flowRuns)).every((r) => r.status === "done")).toBe(true);
  });

  it("sends WhatsApp from the WhatsApp number, with its own consent", async () => {
    await textFlow("whatsapp");
    await withPhone("wa@example.com", "+353863333333", ["whatsapp"]);
    await withPhone("sms-only@example.com", "+353864444444", ["sms"]);
    await start("wa@example.com");
    await start("sms-only@example.com");
    await advanceFlows(NOON);
    expect(twilio.state.messages).toEqual([expect.objectContaining({ To: "whatsapp:+353863333333", From: "whatsapp:+15005550009" })]);
  });

  it("holds texts during quiet hours and sends them at eight in the owner's time zone", async () => {
    await setQuietZone("Europe/Dublin");
    await textFlow();
    const c = await withPhone("night@example.com", "+353865555555", ["sms"]);
    await start("night@example.com");
    await advanceFlows(NIGHT);
    expect(twilio.state.messages).toHaveLength(0);
    const [run] = await db.select().from(flowRuns).where(eq(flowRuns.contactId, c.id));
    expect(run).toMatchObject({ status: "waiting", step: 0 });
    expect(run.nextAt.toISOString()).toBe("2099-12-08T08:00:00.000Z"); // Dublin is on UTC in December
    await advanceFlows(new Date("2099-12-08T08:00:30Z"));
    expect(twilio.state.messages).toHaveLength(1);
    expect(await setQuietZone("Mars/Olympus")).toEqual({ ok: false, error: "That is not a time zone." });
  });

  it("never sends the same step twice, and records a refusal without retrying for ever", async () => {
    await textFlow();
    const c = await withPhone("once@example.com", "+353866666666", ["sms"]);
    await start("once@example.com");
    await Promise.all([advanceFlows(NOON), advanceFlows(NOON)]);
    await db.update(flowRuns).set({ status: "waiting", step: 0, heldUntil: null });
    await advanceFlows(NOON);
    expect(twilio.state.messages).toHaveLength(1);

    twilio.state.fail = { status: 400, code: 21610, message: "Attempt to send to unsubscribed recipient" };
    const d = await withPhone("stopped@example.com", "+353867777777", ["sms"]);
    await start("stopped@example.com");
    await advanceFlows(NOON);
    const [m] = await db.select().from(messages).where(eq(messages.contactId, d.id));
    expect(m).toMatchObject({ status: "failed", error: "Attempt to send to unsubscribed recipient" });
    expect((await getContact(d.id))!.smsConsentAt).toBeNull(); // Twilio says this person said STOP
    expect((await getContact(c.id))!.smsConsentAt).not.toBeNull();
  });

  it("a signed STOP from Twilio withdraws SMS consent; an unsigned one changes nothing", async () => {
    const c = await withPhone("stop@example.com", "+353868888888", ["sms", "whatsapp"]);
    const url = "http://localhost:3999/api/webhooks/twilio";
    const post = (params: Record<string, string>, sign = true) => {
      const data = Object.keys(params).sort().reduce((acc, k) => acc + k + params[k], url);
      const sig = createHmac("sha1", TWILIO_TOKEN).update(data).digest("base64");
      return twilioHook(new Request(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...(sign ? { "x-twilio-signature": sig } : {}) }, body: new URLSearchParams(params).toString() }));
    };
    expect((await post({ From: "+353868888888", Body: " stop " }, false)).status).toBe(403);
    expect((await getContact(c.id))!.smsConsentAt).not.toBeNull();
    expect((await post({ From: "+353868888888", Body: "thanks!" })).status).toBe(200);
    expect((await getContact(c.id))!.smsConsentAt).not.toBeNull();
    expect((await post({ From: "+353868888888", Body: " Stop " })).status).toBe(200);
    const after = (await getContact(c.id))!;
    expect(after.smsConsentAt).toBeNull();
    expect(after.whatsappConsentAt).not.toBeNull();
    expect((await post({ From: "whatsapp:+353868888888", Body: "STOP" })).status).toBe(200);
    expect((await getContact(c.id))!.whatsappConsentAt).toBeNull();
    // A later delivery report updates the message it belongs to.
    const [msg] = await db.insert(messages).values({ channel: "sms", to: "+353868888888", body: "x", status: "sent", providerId: "SM123", contactId: c.id }).returning();
    await post({ MessageSid: "SM123", MessageStatus: "undelivered", ErrorCode: "30003" });
    expect((await db.select().from(messages).where(eq(messages.id, msg.id)))[0]).toMatchObject({ status: "failed", error: "Not delivered (30003)." });
  });

  it("a late 'they said STOP' report counts for the number, also when its contact was deleted meanwhile", async () => {
    const phone = "+353868888889";
    const gone = await withPhone("gone@example.com", phone, ["sms"]);
    await db.insert(messages).values({ channel: "sms", to: phone, body: "x", status: "sent", providerId: "SM321", contactId: gone.id });
    await deleteContact(gone.id);
    const other = await withPhone("other@example.com", phone, ["sms"]);
    const url = "http://localhost:3999/api/webhooks/twilio";
    const params: Record<string, string> = { ErrorCode: "21610", MessageSid: "SM321", MessageStatus: "failed", To: phone };
    const sig = createHmac("sha1", TWILIO_TOKEN).update(Object.keys(params).sort().reduce((acc, k) => acc + k + params[k], url)).digest("base64");
    expect((await twilioHook(new Request(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": sig }, body: new URLSearchParams(params).toString() }))).status).toBe(200);
    expect((await getContact(other.id))!.smsConsentAt).toBeNull();
  });

  it("consent needs a phone number, and changing the number withdraws it", async () => {
    const c = await makeContact({ email: "p@example.com" });
    expect(await setChannelConsent(c.id, "sms", true)).toEqual({ ok: false, error: "Add a phone number first." });
    expect(await setPhone(c.id, "12345")).toEqual({ ok: false, error: "Enter the number with its country code, for example +353 86 123 4567." });
    await setPhone(c.id, "+353861234567");
    expect(await setChannelConsent(c.id, "sms", true)).toEqual({ ok: true });
    await setPhone(c.id, "+353861234567"); // the same number again: nothing changes
    expect((await getContact(c.id))!.smsConsentAt).not.toBeNull();
    await setPhone(c.id, "+353869999999");
    expect((await getContact(c.id))!).toMatchObject({ phone: "+353869999999", smsConsentAt: null });
    await setPhone(c.id, "");
    expect((await getContact(c.id))!.phone).toBeNull();
  });
  it("imports phone numbers and stated consent from a file, and never takes consent away", async () => {
    const kept = await makeContact({ email: "kept@example.com" });
    await setPhone(kept.id, "+353861110000");
    await setChannelConsent(kept.id, "sms", true);
    const csv = ["Email,Phone,SMS consent,WhatsApp consent", "a@example.com,+353 86 123 4567,yes,", "b@example.com,0861234567,yes,yes", "c@example.com,+353861234569,,TRUE", "kept@example.com,+353861110000,no,"].join("\n");
    const mapping = guessMapping(parseCsvHeader(csv).columns);
    expect(mapping).toMatchObject({ Phone: "phone", "SMS consent": "smsConsent", "WhatsApp consent": "whatsappConsent" });
    await runImport(await createImport({ fileName: "phones.csv", csv, mapping }));
    const by = async (email: string) => (await db.select().from(contacts).where(eq(contacts.email, email)))[0];
    expect(await by("a@example.com")).toMatchObject({ phone: "+353861234567", smsConsentAt: expect.any(Date), whatsappConsentAt: null });
    expect(await by("b@example.com")).toMatchObject({ phone: null, smsConsentAt: null, whatsappConsentAt: null }); // no country code: no number, so no consent
    expect(await by("c@example.com")).toMatchObject({ phone: "+353861234569", smsConsentAt: null, whatsappConsentAt: expect.any(Date) });
    expect(await by("kept@example.com")).toMatchObject({ phone: "+353861110000", smsConsentAt: expect.any(Date) });
  });

  it("an agent can add a phone number and must state consent per channel", async () => {
    const agent = await connect((await createKey({ name: "Writer", access: "prepare" })).secret);
    const added = await call(agent, "add_contact", { email: "p@example.com", consent: true, phone: "+353 86 123 4567", sms_consent: true });
    expect(added.data.contact).toMatchObject({ phone: "+353861234567", sms_consent: true, whatsapp_consent: false });
    const id = added.data.contact.id;
    expect((await call(agent, "update_contact", { id, phone: "12345" })).ok).toBe(false);
    const moved = await call(agent, "update_contact", { id, phone: "+353861234999" });
    expect(moved.data).toMatchObject({ phone: "+353861234999", sms_consent: false }); // a new number is a new phone
    expect((await call(agent, "update_contact", { id, whatsapp_consent: true })).data).toMatchObject({ whatsapp_consent: true });
    expect((await call(agent, "update_contact", { id, whatsapp_consent: false })).data).toMatchObject({ whatsapp_consent: false });
    const bare = await call(agent, "add_contact", { email: "q@example.com", consent: true, sms_consent: true });
    expect(bare.ok).toBe(false); // consent without a number means nothing
    expect((await call(agent, "get_contact", { id })).data).toMatchObject({ phone: "+353861234999" });
  });
});
