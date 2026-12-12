import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, flowRuns, sends } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { startFakeSmtp } from "./helpers/smtp";
import { wooOrder } from "./helpers/woo";
import { saveProvider } from "@/lib/providers";
import { setStatus, setTags, upsertContact } from "@/lib/contacts/service";
import { contactFlows, createFlow, deleteFlow, flowStepStats, getFlow, listFlows, setFlowStatus, updateFlow, type StepInput } from "@/lib/flows/service";
import { advanceFlows, enterWinback } from "@/lib/flows/engine";
import { deleteCampaign, listCampaigns, updateCampaign } from "@/lib/campaigns/service";
import { runCampaign, startCampaign } from "@/lib/campaigns/send";
import { storeOrder } from "@/lib/shop/sync";
import { createForm, setFormStatus, updateForm } from "@/lib/site/forms";
import { confirmSignup, deliverConfirms, subscribe } from "@/lib/site/subscribe";
import { createKey } from "@/lib/mcp/keys";
import { call, connect } from "./helpers/mcp";
import { stopBoss } from "@/lib/queue";

type Smtp = Awaited<ReturnType<typeof startFakeSmtp>>;
const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);
const runOf = async (contactId: string) => (await db.select().from(flowRuns).where(eq(flowRuns.contactId, contactId)))[0];

describe("flows", () => {
  let smtp: Smtp;
  beforeEach(async () => {
    await resetDb();
    smtp = await startFakeSmtp();
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Tea Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
  });
  afterEach(() => smtp.stop());
  afterAll(stopBoss);

  /** A live flow: wait 1 day, then one email. Returns the flow and the email's campaign id. */
  async function welcome(trigger: Parameters<typeof createFlow>[0]["trigger"] = { type: "subscribed" }, extra: StepInput[] = []) {
    const f = await createFlow({ name: "Welcome", trigger });
    const withSteps = await updateFlow(f.id, { steps: [{ type: "wait", amount: 1, unit: "days" }, { type: "email" }, ...extra] });
    const emailStep = withSteps.steps.find((s) => s.type === "email")!;
    if (emailStep.type !== "email") throw new Error("no email step");
    await updateCampaign(emailStep.campaignId, { subject: "Welcome, {{first_name|friend}}", blocks: [{ id: "a", type: "text", text: "Glad you are here." }] });
    expect(await setFlowStatus(f.id, "live")).toEqual({ ok: true });
    return { id: f.id, campaignId: emailStep.campaignId };
  }
  const deliver = async (campaignId: string) => runCampaign(campaignId, { sleep: async () => {} });

  it("sends a new subscriber the email after the wait, once", async () => {
    const f = await welcome();
    const { contact } = await upsertContact({ email: "new@example.com", firstName: "Nia" });
    expect(await runOf(contact.id)).toMatchObject({ status: "waiting", step: 0 });
    await advanceFlows();
    expect(await runOf(contact.id)).toMatchObject({ status: "waiting", step: 1 });
    await advanceFlows(later(60));
    await deliver(f.campaignId);
    expect(smtp.messages).toHaveLength(0); // a day has not passed
    await advanceFlows(later(24 * 60 + 1));
    await deliver(f.campaignId);
    expect(smtp.messages.map((m) => [m.to, m.subject])).toEqual([["new@example.com", "Welcome, Nia"]]);
    expect(await runOf(contact.id)).toMatchObject({ status: "done" });
    // Running everything again, or the same trigger again, sends nothing more.
    await advanceFlows(later(3 * 24 * 60));
    await upsertContact({ email: "new@example.com" });
    await deliver(f.campaignId);
    expect(smtp.messages).toHaveLength(1);
    expect((await db.select().from(campaigns).where(eq(campaigns.id, f.campaignId)))[0].status).toBe("sending"); // a flow email never "finishes"
    expect((await listFlows())[0]).toMatchObject({ name: "Welcome", status: "live", entered: 1, waiting: 0, done: 1 });
  });

  it("does not start for imported people, people who still have to confirm, or while the flow is not live", async () => {
    const f = await welcome();
    await upsertContact({ email: "imported@example.com", fromImport: true });
    await upsertContact({ email: "pending@example.com", pending: true });
    await setFlowStatus(f.id, "paused");
    await upsertContact({ email: "while-paused@example.com" });
    expect(await db.select().from(flowRuns)).toHaveLength(0);
  });

  it("starts when a website signup is confirmed", async () => {
    await welcome();
    const form = await createForm({ name: "Popup", kind: "popup" });
    await updateForm(form.id, { confirm: true });
    await setFormStatus(form.id, "live");
    await subscribe({ formId: form.id, email: "site@example.com" });
    expect(await db.select().from(flowRuns)).toHaveLength(0);
    await deliverConfirms();
    const token = smtp.messages[0].html.match(/\/c\/([^"]+)"/)![1];
    await confirmSignup(token);
    await confirmSignup(token);
    expect(await db.select().from(flowRuns)).toHaveLength(1);
  });

  it("skips the email for someone who unsubscribed while waiting", async () => {
    const f = await welcome();
    const { contact } = await upsertContact({ email: "gone@example.com" });
    await advanceFlows();
    await setStatus(contact.id, "unsubscribed");
    await advanceFlows(later(24 * 60 + 1));
    await deliver(f.campaignId);
    expect(smtp.messages).toHaveLength(0);
    expect(await db.select().from(sends)).toHaveLength(0);
    expect(await runOf(contact.id)).toMatchObject({ status: "done" });
  });

  it("a paused flow holds everyone where they are, and goes on when live again", async () => {
    const f = await welcome();
    const { contact } = await upsertContact({ email: "held@example.com" });
    await advanceFlows();
    await setFlowStatus(f.id, "paused");
    await advanceFlows(later(48 * 60));
    await deliver(f.campaignId);
    expect(smtp.messages).toHaveLength(0);
    expect(await runOf(contact.id)).toMatchObject({ status: "waiting", step: 1 });
    await expect(updateFlow(f.id, { name: "Welcome 2" })).resolves.toMatchObject({ name: "Welcome 2" }); // paused: may be changed
    await setFlowStatus(f.id, "live");
    await expect(updateFlow(f.id, { name: "Nope" })).rejects.toThrow("Pause the flow to change it.");
    await advanceFlows(later(48 * 60));
    await deliver(f.campaignId);
    expect(smtp.messages).toHaveLength(1);
  });

  it("starts on a tag, and a check step lets only matching people continue", async () => {
    const f = await welcome({ type: "tag_added", tag: "VIP" });
    const flow = (await getFlow(f.id))!;
    await setFlowStatus(f.id, "paused");
    await updateFlow(f.id, { steps: [{ type: "check", filter: { version: 1, match: "all", conditions: [{ type: "field", field: "country", op: "equals", value: "IE" }] } }, ...flow.steps.filter((s) => s.type === "email")] });
    await setFlowStatus(f.id, "live");
    const ie = await makeContact({ email: "ie@example.com", fields: { country: "IE" } });
    const de = await makeContact({ email: "de@example.com", fields: { country: "DE" } });
    const other = await makeContact({ email: "other@example.com" });
    await setTags(ie.id, ["vip"]);
    await setTags(de.id, ["vip", "tea"]);
    await setTags(other.id, ["tea"]);
    await setTags(ie.id, ["vip", "again"]); // already had the tag: no second start
    expect(await db.select().from(flowRuns)).toHaveLength(2);
    await advanceFlows();
    await deliver(f.campaignId);
    expect(smtp.messages.map((m) => m.to)).toEqual(["ie@example.com"]);
    expect(await runOf(de.id)).toMatchObject({ status: "left", reason: "Did not match the condition." });
  });

  it("starts on a fresh paid order, not on old orders copied from the shop", async () => {
    const f = await welcome({ type: "order_placed" });
    const p = await makeContact({ email: "buyer@example.com" });
    const q = await makeContact({ email: "old@example.com" });
    const ago = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 19);
    await storeOrder(wooOrder(1, q.email, { date_created_gmt: ago(40) }));
    await storeOrder(wooOrder(2, p.email, { date_created_gmt: ago(0), status: "pending" }));
    expect(await db.select().from(flowRuns)).toHaveLength(0);
    await storeOrder(wooOrder(2, p.email, { date_created_gmt: ago(0), status: "processing" }));
    await storeOrder(wooOrder(2, p.email, { date_created_gmt: ago(0), status: "completed" }));
    await storeOrder(wooOrder(3, p.email, { date_created_gmt: ago(0) }));
    expect((await db.select().from(flowRuns)).map((r) => r.contactId)).toEqual([p.id]);
    expect(f.id).toBeTruthy();
  });

  it("win-back finds people whose last paid order is old enough", async () => {
    await welcome({ type: "no_order", days: 60 });
    const lapsed = await makeContact({ email: "lapsed@example.com" });
    const recent = await makeContact({ email: "recent@example.com" });
    await makeContact({ email: "never@example.com" });
    const ago = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 19);
    await storeOrder(wooOrder(1, lapsed.email, { date_created_gmt: ago(90) }));
    await storeOrder(wooOrder(2, recent.email, { date_created_gmt: ago(90) }));
    await storeOrder(wooOrder(3, recent.email, { date_created_gmt: ago(10) }));
    expect(await enterWinback()).toBe(1);
    expect(await enterWinback()).toBe(0);
    expect((await db.select().from(flowRuns)).map((r) => r.contactId)).toEqual([lapsed.id]);
  });

  it("a restart in the middle sends nothing twice and loses nobody", async () => {
    const f = await welcome();
    const { contact } = await upsertContact({ email: "twice@example.com" });
    await advanceFlows();
    await Promise.all([advanceFlows(later(24 * 60 + 1)), advanceFlows(later(24 * 60 + 1)), advanceFlows(later(24 * 60 + 1))]);
    // A worker that died after taking the run: its hold runs out and another round picks the run up.
    await db.execute(sql`update flow_runs set status = 'waiting', step = 1, next_at = now() - interval '1 minute'`);
    await advanceFlows(later(24 * 60 + 30));
    await deliver(f.campaignId);
    expect(smtp.messages).toHaveLength(1);
    expect(await db.select().from(sends)).toHaveLength(1);
    expect(await runOf(contact.id)).toMatchObject({ status: "done" });
  });

  it("reports what each step did, and which flows a person is in", async () => {
    const f = await welcome();
    const { contact } = await upsertContact({ email: "new@example.com" });
    await upsertContact({ email: "second@example.com" });
    await advanceFlows(later(1)); // a minute on: the database clock is finer than this one, and "now" can fall just before the second person was added
    await advanceFlows(later(24 * 60 + 2));
    await deliver(f.campaignId);
    const steps = (await getFlow(f.id))!.steps;
    const stats = await flowStepStats(f.id);
    expect(stats[steps[1].id]).toMatchObject({ subject: "Welcome, {{first_name|friend}}", sent: 2, failed: 0 });
    expect(stats[steps[0].id]).toMatchObject({ came: 2, waiting: 0, sent: 0 });
    expect(await contactFlows(contact.id)).toMatchObject([{ flowId: f.id, name: "Welcome", status: "done" }]);
  });

  it("will not go live without steps, a subject, or a mail provider", async () => {
    const f = await createFlow({ name: "Empty", trigger: { type: "subscribed" } });
    expect(await setFlowStatus(f.id, "live")).toEqual({ ok: false, error: "Add at least one step." });
    await updateFlow(f.id, { steps: [{ type: "email" }] });
    expect(await setFlowStatus(f.id, "live")).toEqual({ ok: false, error: "Step 1: the email needs a subject line." });
    await expect(updateFlow(f.id, { steps: [{ type: "wait", amount: 0, unit: "days" }] })).rejects.toThrow();
    await expect(createFlow({ name: "Bad", trigger: { type: "tag_added", tag: "" } as never })).rejects.toThrow();
  });

  it("keeps flow emails out of the campaign list and out of an agent's hands", async () => {
    const f = await welcome();
    expect(await listCampaigns()).toHaveLength(0);
    expect(await startCampaign(f.campaignId)).toEqual({ ok: false, error: "This email belongs to a flow. It is sent by the flow." });
    await expect(deleteCampaign(f.campaignId)).rejects.toThrow();
    const agent = await connect((await createKey({ name: "Writer", access: "prepare" })).secret);
    // While the flow is live its email is closed to everyone; an agent can never send it or ask to send it.
    expect((await call(agent, "update_campaign", { id: f.campaignId, subject: "Buy now!!!" })).ok).toBe(false);
    expect((await call(agent, "request_send", { id: f.campaignId })).ok).toBe(false);
    expect((await db.select().from(campaigns))[0].subject).toBe("Welcome, {{first_name|friend}}");
    await setFlowStatus(f.id, "paused");
    expect((await call(agent, "request_send", { id: f.campaignId })).ok).toBe(false);
    expect((await call(agent, "list_campaigns")).data.campaigns).toHaveLength(0);
    const flows = await call(agent, "list_flows");
    expect(flows.data.flows).toMatchObject([{ id: f.id, name: "Welcome", status: "paused", trigger: "When someone subscribes" }]);
    expect((await call(agent, "get_flow", { id: f.id })).data.steps).toHaveLength(2);
    await deleteFlow(f.id);
    expect(await db.select().from(campaigns)).toHaveLength(0);
    expect(await db.select().from(flowRuns)).toHaveLength(0);
  });
});
