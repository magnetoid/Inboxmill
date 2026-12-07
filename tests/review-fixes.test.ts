import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { contacts, flowRuns, messages } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { startFakeSmtp } from "./helpers/smtp";
import { startFakeTwilio, TWILIO_SID, TWILIO_TOKEN } from "./helpers/twilio";
import { saveProvider } from "@/lib/providers";
import { setStatus, setTags, upsertContact } from "@/lib/contacts/service";
import { setChannelConsent, setPhone } from "@/lib/channels/consent";
import { saveTextSettings } from "@/lib/channels/settings";
import { createFlow, setFlowStatus, updateFlow } from "@/lib/flows/service";
import { advanceFlows } from "@/lib/flows/engine";
import { updateCampaign } from "@/lib/campaigns/service";
import { runCampaign } from "@/lib/campaigns/send";
import { createForm, setFormStatus, updateForm } from "@/lib/site/forms";
import { confirmSignup, deliverConfirms, subscribe } from "@/lib/site/subscribe";
import { createKey } from "@/lib/mcp/keys";
import { call, connect } from "./helpers/mcp";
import { stopBoss } from "@/lib/queue";

// Far ahead on purpose: people enter a flow at the real time, so a date that has passed would never be due.
const NOON = new Date("2099-12-07T12:00:00Z");
const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);

describe("what the whole-branch review found", () => {
  let smtp: Awaited<ReturnType<typeof startFakeSmtp>>;
  let twilio: Awaited<ReturnType<typeof startFakeTwilio>>;
  beforeEach(async () => {
    await resetDb();
    smtp = await startFakeSmtp();
    twilio = await startFakeTwilio();
    process.env.TWILIO_API_BASE = twilio.url;
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Tea Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
    await saveTextSettings({ accountSid: TWILIO_SID, authToken: TWILIO_TOKEN, smsFrom: "+15005550006", whatsappFrom: "" });
  });
  afterEach(async () => {
    delete process.env.TWILIO_API_BASE;
    await twilio.stop();
    await smtp.stop();
  });
  afterAll(stopBoss);

  async function emailFlow(trigger: Parameters<typeof createFlow>[0]["trigger"]) {
    const f = await createFlow({ name: "Welcome", trigger });
    const withSteps = await updateFlow(f.id, { steps: [{ type: "email" }] });
    const step = withSteps.steps[0];
    if (step.type !== "email") throw new Error("no email step");
    await updateCampaign(step.campaignId, { subject: "Welcome", blocks: [{ id: "a", type: "text", text: "Glad you are here." }] });
    expect(await setFlowStatus(f.id, "live")).toEqual({ ok: true });
    return { id: f.id, campaignId: step.campaignId };
  }
  async function smsFlow() {
    const f = await createFlow({ name: "Texts", trigger: { type: "tag_added", tag: "texts" } });
    await updateFlow(f.id, { steps: [{ type: "sms", text: "Your tea is waiting." }] });
    expect(await setFlowStatus(f.id, "live")).toEqual({ ok: true });
  }

  it("an agent adding or tagging a contact never starts a flow", async () => {
    await emailFlow({ type: "subscribed" });
    await smsFlow();
    const agent = await connect((await createKey({ name: "Janus", access: "prepare" })).secret);
    const added = await call(agent, "add_contact", { email: "picked@example.com", consent: true, phone: "+353861111111", sms_consent: true, tags: ["texts"] });
    expect(added.ok).toBe(true);
    const existing = await makeContact({ email: "old@example.com" });
    await db.delete(flowRuns);
    expect((await call(agent, "set_contact_tags", { id: existing.id, tags: ["texts"] })).ok).toBe(true);
    expect(await db.select().from(flowRuns)).toHaveLength(0);
    await advanceFlows(NOON);
    expect(twilio.state.messages).toHaveLength(0);
    // The owner tagging the same way still starts it.
    await setTags(existing.id, []);
    await setTags(existing.id, ["texts"]);
    expect(await db.select().from(flowRuns)).toHaveLength(1);
  });

  it("does not text someone who complained or has not confirmed yet, whatever consent is on record", async () => {
    await smsFlow();
    const mk = async (email: string, phone: string) => {
      const c = await makeContact({ email });
      await setPhone(c.id, phone);
      await setChannelConsent(c.id, "sms", true);
      return c;
    };
    const fine = await mk("fine@example.com", "+353861111111");
    const angry = await mk("angry@example.com", "+353862222222");
    const waiting = await mk("waiting@example.com", "+353863333333");
    await setStatus(angry.id, "complained");
    await db.update(contacts).set({ status: "pending" }).where(eq(contacts.id, waiting.id));
    await db.execute(sql`insert into flow_runs (flow_id, contact_id) select f.id, c.id from flows f, contacts c`);
    await advanceFlows(NOON);
    expect(twilio.state.messages.map((m) => m.To)).toEqual(["+353861111111"]);
    expect((await db.select().from(messages)).map((m) => m.contactId)).toEqual([fine.id]);
  });

  it("a signup that still has to confirm gets the tag flow after confirming, not a skipped email before", async () => {
    const f = await emailFlow({ type: "tag_added", tag: "newsletter" });
    const form = await createForm({ name: "Popup", kind: "popup" });
    await updateForm(form.id, { confirm: true, tags: ["newsletter"] });
    await setFormStatus(form.id, "live");
    await subscribe({ formId: form.id, email: "site@example.com" });
    expect(await db.select().from(flowRuns)).toHaveLength(0);
    await deliverConfirms();
    const token = smtp.messages[0].html.match(/\/c\/([^"]+)"/)![1];
    expect(await confirmSignup(token)).toEqual({ ok: true });
    expect(await db.select().from(flowRuns)).toHaveLength(1);
    await advanceFlows(later(1));
    await runCampaign(f.campaignId, { sleep: async () => {} });
    expect(smtp.messages.filter((m) => m.subject === "Welcome").map((m) => m.to)).toEqual(["site@example.com"]);
  });

  it("a live flow's email does not lock agents out of that contact for good", async () => {
    const f = await emailFlow({ type: "subscribed" });
    const { contact } = await upsertContact({ email: "new@example.com" });
    await advanceFlows(later(1));
    await runCampaign(f.campaignId, { sleep: async () => {} });
    expect(smtp.messages).toHaveLength(1);
    const agent = await connect((await createKey({ name: "Janus", access: "prepare" })).secret);
    expect((await call(agent, "update_contact", { id: contact.id, first_name: "Nia" })).ok).toBe(true);
  });

  it("has indexes for the Reports page's time windows", async () => {
    const r = await db.execute<{ indexdef: string }>(sql`select indexdef from pg_indexes where schemaname = 'public'`);
    const defs = r.rows.map((x) => x.indexdef).join("\n");
    expect(defs).toMatch(/on public\.sends .*\(sent_at\)/i);
    expect(defs).toMatch(/on public\.sends .*\(first_opened_at\)/i);
    expect(defs).toMatch(/on public\.sends .*\(first_clicked_at\)/i);
    expect(defs).toMatch(/on public\.events .*\(kind, created_at\)/i);
    expect(defs).toMatch(/on public\.messages .*\(created_at\)/i);
    expect(defs).toMatch(/on public\.flow_runs .*\(contact_id\)/i);
  });

  it("does the clock-bound work of the minute before the slow flow sending, judged by the minute it started in", async () => {
    const { minuteRound } = await import("@/worker/run");
    const f = await createFlow({ name: "Come back", trigger: { type: "no_order", days: 60 } });
    await updateFlow(f.id, { steps: [{ type: "wait", amount: 1, unit: "days" }] });
    await setFlowStatus(f.id, "live");
    const c = await makeContact({ email: "quiet@example.com" });
    await db.execute(sql`insert into orders (external_id, number, email, contact_id, status, total_cents, currency, placed_at) values ('1', '1', 'quiet@example.com', ${c.id}, 'completed', 1000, 'EUR', now() - interval '90 days')`);
    let seenAtAdvance = -1;
    await minuteRound(new Date("2026-12-07T03:00:20Z"), {
      advance: async () => {
        seenAtAdvance = (await db.select().from(flowRuns)).length;
      },
    });
    expect(seenAtAdvance).toBe(1); // the 03:00 win-back check already ran
  });
});
