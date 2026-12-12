// Messages about an order: flows that also reach people who are not subscribed.
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { contacts, flowRuns, orders, suppressions } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { startFakeSmtp } from "./helpers/smtp";
import { wooOrder } from "./helpers/woo";
import { saveProvider } from "@/lib/providers";
import { audienceCounts, setStatus, upsertContact } from "@/lib/contacts/service";
import { createFlow, getFlow, setFlowStatus, updateFlow, type StepInput } from "@/lib/flows/service";
import { advanceFlows } from "@/lib/flows/engine";
import { sendTest, updateCampaign } from "@/lib/campaigns/service";
import { runCampaign } from "@/lib/campaigns/send";
import { hadEmailLately } from "@/lib/campaigns/timing";
import { createForm, setFormStatus } from "@/lib/site/forms";
import { subscribe } from "@/lib/site/subscribe";
import { storeOrder } from "@/lib/shop/sync";
import { trackEvent } from "@/lib/events/custom";
import { allSteps, type Trigger } from "@/lib/flows/types";
import { stopBoss } from "@/lib/queue";

const gmt = (hoursAgo = 1) => new Date(Date.now() - hoursAgo * 3600_000).toISOString().slice(0, 19);
const fresh = (id: number, email: string, over: Record<string, unknown> = {}) => wooOrder(id, email, { status: "processing", date_created_gmt: gmt(), date_modified_gmt: gmt(), ...over });
const PLACED: Trigger = { type: "order_placed", every: true };

describe("transactional flows", () => {
  let smtp: Awaited<ReturnType<typeof startFakeSmtp>>;
  beforeEach(async () => {
    await resetDb();
    smtp = await startFakeSmtp();
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Tea Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
  });
  afterEach(() => smtp.stop());
  afterAll(stopBoss);

  async function live(trigger: Trigger, opts: { transactional?: boolean; steps?: StepInput[]; blocks?: object[] } = {}) {
    const f = await createFlow({ name: "Order", trigger });
    const made = await updateFlow(f.id, { steps: opts.steps ?? [{ type: "email" }], transactional: opts.transactional });
    for (const s of allSteps(made.steps)) if (s.type === "email") await updateCampaign(s.campaignId, { subject: "Your order", blocks: (opts.blocks as never) ?? [{ id: "a", type: "text", text: "Thank you for your order" }] });
    expect(await setFlowStatus(f.id, "live")).toEqual({ ok: true });
    return (await getFlow(f.id))!;
  }
  const emailOf = (f: { steps: Parameters<typeof allSteps>[0] }) => allSteps(f.steps).flatMap((s) => (s.type === "email" ? [s.campaignId] : []));
  async function go(f: { steps: Parameters<typeof allSteps>[0] }) {
    await advanceFlows();
    for (const id of emailOf(f)) await runCampaign(id, { sleep: async () => {} });
  }
  const got = () => smtp.messages.map((m) => m.to).sort();

  it("reaches someone who unsubscribed, without an unsubscribe line; an ordinary flow does not", async () => {
    const about = await live(PLACED, { transactional: true });
    const ad = await live(PLACED);
    const c = await makeContact({ email: "gone@example.com" });
    await setStatus(c.id, "unsubscribed");
    await storeOrder(fresh(1, "gone@example.com"));
    await go(about);
    await go(ad);
    expect(got()).toEqual(["gone@example.com"]);
    expect(Object.keys(smtp.messages[0].headers).join(" ")).not.toMatch(/unsubscribe/i);
    expect(smtp.messages[0].html).not.toMatch(/unsubscribe|because you subscribed/i);
    expect(smtp.messages[0].html).toContain("1 Test Street");
  });

  it("never reaches an address that bounced or reported spam", async () => {
    const f = await live(PLACED, { transactional: true });
    for (const [i, status] of (["bounced", "complained"] as const).entries()) {
      const c = await makeContact({ email: `${status}@example.com` });
      await setStatus(c.id, status);
      await storeOrder(fresh(10 + i, c.email));
    }
    // A bounce known only from the suppression list counts too.
    await makeContact({ email: "listed@example.com" });
    await db.insert(suppressions).values({ email: "listed@example.com", reason: "bounced" });
    await storeOrder(fresh(20, "listed@example.com"));
    await go(f);
    expect(got()).toEqual([]);
  });

  it("is only for flows about an order or an event, and another start clears it", async () => {
    const f = await createFlow({ name: "Cart", trigger: { type: "cart_abandoned", hours: 2 } });
    await expect(updateFlow(f.id, { transactional: true })).rejects.toThrow(/starts with an order or a custom event/);
    const o = await createFlow({ name: "Order", trigger: PLACED });
    expect((await updateFlow(o.id, { transactional: true })).transactional).toBe(true);
    expect((await updateFlow(o.id, { trigger: { type: "subscribed" } })).transactional).toBe(false);
  });

  it("holds nobody back", async () => {
    const f = await createFlow({ name: "Order", trigger: PLACED });
    await updateFlow(f.id, { holdoutPercent: 10 });
    expect(await updateFlow(f.id, { transactional: true })).toMatchObject({ transactional: true, holdoutPercent: 0 });
    await expect(updateFlow(f.id, { holdoutPercent: 10 })).rejects.toThrow(/nobody is held back/);
  });

  it("refuses to go live with product picks or a discount code in it", async () => {
    const f = await createFlow({ name: "Order", trigger: PLACED });
    const made = await updateFlow(f.id, { steps: [{ type: "email" }], transactional: true });
    const [id] = emailOf(made);
    await updateCampaign(id, { subject: "Your order", blocks: [{ id: "c", type: "columns", columns: [[{ id: "p", type: "products", source: "best_sellers", max: 3, perRow: 1, label: "Buy" }], []] }] });
    expect(await setFlowStatus(f.id, "live")).toEqual({ ok: false, error: "Step 1: product picks and discount codes are advertising. Take them out, or turn off “About an order”." });
    await updateCampaign(id, { blocks: [{ id: "p", type: "products", source: "subject", max: 1, perRow: 1, label: "Buy" }] });
    expect((await setFlowStatus(f.id, "live")).ok).toBe(false);
    await updateCampaign(id, { blocks: [{ id: "a", type: "text", text: "Thank you" }], coupon: { type: "percent", amount: 10, days: 7 } });
    expect((await setFlowStatus(f.id, "live")).ok).toBe(false);
    await updateCampaign(id, { coupon: null });
    expect(await setFlowStatus(f.id, "live")).toEqual({ ok: true });
  });

  it("does not use up the message limit", async () => {
    const f = await live(PLACED, { transactional: true });
    const c = await makeContact({ email: "a@example.com" });
    await storeOrder(fresh(1, c.email));
    await go(f);
    expect(got()).toEqual(["a@example.com"]);
    const other = { id: "00000000-0000-0000-0000-000000000000", resendOf: null };
    expect(await hadEmailLately(c.id, other, 24)).toBe(false);
  });

  it("a test email looks like the real one", async () => {
    const f = await live(PLACED, { transactional: true });
    await sendTest(emailOf(f)[0], "me@example.com");
    expect(Object.keys(smtp.messages[0].headers).join(" ")).not.toMatch(/unsubscribe/i);
    expect(smtp.messages[0].html).not.toMatch(/because you subscribed/i);
  });

  it("works for a custom event too", async () => {
    const f = await live({ type: "event", name: "Invoice ready" }, { transactional: true });
    const c = await makeContact({ email: "e@example.com" });
    await setStatus(c.id, "unsubscribed");
    await trackEvent({ email: c.email, name: "Invoice ready" });
    await go(f);
    expect(got()).toEqual(["e@example.com"]);
  });

  describe("buyers who are not contacts", () => {
    const find = async (email: string) => (await db.select().from(contacts).where(eq(contacts.email, email)))[0];

    it("get their order emails, and nothing else", async () => {
      const about = await live(PLACED, { transactional: true });
      const ad = await live(PLACED);
      await storeOrder(fresh(1, "buyer@example.com"));
      await go(about);
      await go(ad);
      expect(got()).toEqual(["buyer@example.com"]);
      const c = await find("buyer@example.com");
      expect(c).toMatchObject({ status: "unsubscribed", customerOnly: true, firstName: "Test", lastName: "Buyer" });
      expect((await db.select().from(orders))[0].contactId).toBe(c.id);
      expect(await db.select().from(suppressions)).toEqual([]);
      expect(await audienceCounts()).toMatchObject({ total: 1, subscribed: 0, unsubscribed: 0, customers: 1 });
    });

    it("stay unknown when no live flow is about orders", async () => {
      await live(PLACED);
      await storeOrder(fresh(1, "buyer@example.com"));
      expect(await find("buyer@example.com")).toBeUndefined();
    });

    it("stay unknown for old orders", async () => {
      await live(PLACED, { transactional: true });
      await storeOrder(fresh(1, "buyer@example.com", { date_created_gmt: gmt(24 * 30) }));
      expect(await find("buyer@example.com")).toBeUndefined();
    });

    it("are subscribed by signing up later, like anyone new", async () => {
      await live(PLACED, { transactional: true });
      const welcome = await live({ type: "subscribed" });
      await storeOrder(fresh(1, "buyer@example.com"));
      const form = await createForm({ name: "News", kind: "popup" });
      await setFormStatus(form.id, "live");
      const { confirm } = form;
      expect(await subscribe({ formId: form.id, email: "buyer@example.com" })).toMatchObject({ ok: true });
      const c = await find("buyer@example.com");
      expect(c).toMatchObject({ status: confirm ? "pending" : "subscribed", customerOnly: false });
      if (!confirm) expect(await db.select().from(flowRuns).where(and(eq(flowRuns.flowId, welcome.id), eq(flowRuns.contactId, c.id)))).toHaveLength(1);
    });

    it("are subscribed by being added by hand, and stay out once they say no", async () => {
      await live(PLACED, { transactional: true });
      await storeOrder(fresh(1, "buyer@example.com"));
      const { contact, outcome } = await upsertContact({ email: "buyer@example.com", tags: ["tea"] });
      expect(outcome).toBe("added");
      expect(contact).toMatchObject({ status: "subscribed", customerOnly: false });
      await storeOrder(fresh(2, "second@example.com"));
      await setStatus((await find("second@example.com")).id, "unsubscribed");
      expect(await find("second@example.com")).toMatchObject({ customerOnly: false, status: "unsubscribed" });
      expect((await upsertContact({ email: "second@example.com" })).contact.status).toBe("unsubscribed");
    });
  });

  it("remembers which order started a flow that takes a person once, and takes them once", async () => {
    const f = await live({ type: "order_placed" }, { steps: [{ type: "wait", amount: 1, unit: "days" }, { type: "email" }], blocks: [{ id: "a", type: "text", text: "Order {{order_number}}" }] });
    await makeContact({ email: "ana@example.com" });
    await Promise.all([storeOrder(fresh(1, "ana@example.com")), storeOrder(fresh(2, "ana@example.com"))]);
    await storeOrder(fresh(3, "ana@example.com"));
    const runs = await db.select().from(flowRuns);
    expect(runs).toHaveLength(1);
    const [first] = await db.select().from(orders).where(eq(orders.id, runs[0].entryKey.split(":")[1]));
    await advanceFlows();
    await advanceFlows(new Date(Date.now() + 25 * 3600_000));
    for (const id of emailOf(f)) await runCampaign(id, { sleep: async () => {} });
    expect(smtp.messages).toHaveLength(1);
    expect(smtp.messages[0].html).toContain(`Order ${first.number}`);
  });

  it("lets go of a person waiting in a once-only flow when that order is cancelled", async () => {
    await live({ type: "order_placed" }, { steps: [{ type: "wait", amount: 1, unit: "days" }, { type: "email" }] });
    await makeContact({ email: "bo@example.com" });
    await storeOrder(fresh(1, "bo@example.com"));
    await advanceFlows();
    await storeOrder(fresh(1, "bo@example.com", { status: "cancelled" }));
    await storeOrder(fresh(2, "bo@example.com"));
    await advanceFlows(new Date(Date.now() + 25 * 3600_000));
    expect((await db.select().from(flowRuns)).map((r) => [r.status, r.reason])).toEqual([["left", "The order was cancelled."]]);
  });

  it("keeps one contact when a buyer's order and their signup arrive at once", async () => {
    const all = await Promise.all([1, 2, 3].flatMap(() => [upsertContact({ email: "both@example.com", customerOnly: true }), upsertContact({ email: "both@example.com", firstName: "Bo" })]));
    expect(new Set(all.map((r) => r.contact.id)).size).toBe(1);
    const [c] = await db.select().from(contacts).where(eq(contacts.email, "both@example.com"));
    expect(c).toMatchObject({ status: "subscribed", customerOnly: false, firstName: "Bo" });
  });
});
