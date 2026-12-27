// A cart reminder stops for someone who checked out right away and paid later (bank transfer).
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { flowRuns, siteEvents, visitors } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { startFakeSmtp } from "./helpers/smtp";
import { wooOrder } from "./helpers/woo";
import { saveProvider } from "@/lib/providers";
import { getContact } from "@/lib/contacts/service";
import { createFlow, getFlow, setFlowStatus, updateFlow, type StepInput } from "@/lib/flows/service";
import { advanceFlows, enterTimedFlows } from "@/lib/flows/engine";
import { updateCampaign } from "@/lib/campaigns/service";
import { storeOrder } from "@/lib/shop/sync";
import { allSteps, type Rules } from "@/lib/flows/types";
import { stopBoss } from "@/lib/queue";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const gmt = (ms: number) => new Date(Date.now() + ms).toISOString().slice(0, 19);

describe("cart reminders and orders paid later", () => {
  let smtp: Awaited<ReturnType<typeof startFakeSmtp>>;
  beforeEach(async () => {
    await resetDb();
    smtp = await startFakeSmtp();
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Tea Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
  });
  afterEach(() => smtp.stop());
  afterAll(stopBoss);

  async function live(steps: StepInput[], rules?: Rules) {
    const f = await createFlow({ name: "Cart", trigger: { type: "cart_abandoned", hours: 2 } });
    const made = await updateFlow(f.id, { steps, rules });
    for (const s of allSteps(made.steps)) if (s.type === "email") await updateCampaign(s.campaignId, { subject: `Email ${s.id}`, blocks: [{ id: "a", type: "text", text: "Hello" }] });
    expect(await setFlowStatus(f.id, "live")).toEqual({ ok: true });
    return (await getFlow(f.id))!;
  }
  async function cart(contactId: string, ago: number, kind: "add_to_cart" | "product_view" = "add_to_cart") {
    const visitorId = randomUUID();
    await db.insert(visitors).values({ id: visitorId, contactId });
    const [e] = await db.insert(siteEvents).values({ visitorId, contactId, kind, url: "https://shop.example.com/p/tea", product: { id: "tea-1", name: "Tea", price: 12 }, createdAt: new Date(Date.now() - ago) }).returning();
    return e;
  }
  /** Put in the cart 2 hours 10 minutes ago, checked out by bank transfer 5 minutes later, in the flow since now. */
  async function waitingForMoney(email: string) {
    const c = await makeContact({ email });
    await cart(c.id, 2 * HOUR + 10 * MINUTE);
    await storeOrder(wooOrder(1, email, { status: "on-hold", date_created_gmt: gmt(-2 * HOUR - 5 * MINUTE), date_modified_gmt: gmt(-2 * HOUR - 5 * MINUTE) }));
    expect(await enterTimedFlows()).toBe(1);
    return c;
  }
  const paid = (email: string) => storeOrder(wooOrder(1, email, { status: "processing", date_created_gmt: gmt(-2 * HOUR - 5 * MINUTE), date_modified_gmt: gmt(0) }));
  const run = async () => (await db.select().from(flowRuns))[0];

  it("no second reminder once the order placed right after the cart is paid", async () => {
    await live([{ type: "email" }, { type: "wait", amount: 1, unit: "days" }, { type: "email" }]);
    await waitingForMoney("bank@example.com");
    await advanceFlows();
    expect(await run()).toMatchObject({ status: "waiting", step: 2 });
    await paid("bank@example.com");
    await advanceFlows(new Date(Date.now() + DAY + HOUR));
    expect(await run()).toMatchObject({ status: "left", reason: "Ordered." });
  });

  it("an order from before that cart still does not stop the reminder", async () => {
    await live([{ type: "email" }]);
    const c = await makeContact({ email: "again@example.com" });
    await storeOrder(wooOrder(2, c.email, { status: "processing", date_created_gmt: gmt(-3 * HOUR), date_modified_gmt: gmt(-3 * HOUR) }));
    await cart(c.id, 2 * HOUR + 10 * MINUTE);
    await enterTimedFlows();
    await advanceFlows();
    expect(await run()).toMatchObject({ status: "done" });
  });

  it("falls back to the hours of the flow when the cart is no longer known", async () => {
    await live([{ type: "wait", amount: 1, unit: "days" }, { type: "email" }]);
    const c = await waitingForMoney("pruned@example.com");
    await advanceFlows();
    await paid(c.email);
    await db.delete(siteEvents);
    // Placed before "entered less the hours": the old boundary does not see it.
    await advanceFlows(new Date(Date.now() + DAY + HOUR));
    expect(await run()).toMatchObject({ status: "done" });
    // An order inside that boundary is seen as before, also with a key that is not a cart's.
    await db.update(flowRuns).set({ status: "waiting", step: 1, stepId: (await getFlow((await run()).flowId))!.steps[1].id, nextAt: new Date(), entryKey: "cart:not-an-id" });
    await storeOrder(wooOrder(3, c.email, { status: "processing", date_created_gmt: gmt(-HOUR), date_modified_gmt: gmt(-HOUR) }));
    await advanceFlows();
    expect(await run()).toMatchObject({ status: "left", reason: "Ordered." });
  });

  it("the rule to leave on an order sees it too", async () => {
    await live([{ type: "wait", amount: 1, unit: "days" }, { type: "change", what: "tag_add", name: "reminded" }], { exit: { ordered: true } });
    const c = await waitingForMoney("rule@example.com");
    await advanceFlows();
    await paid(c.email);
    await advanceFlows(new Date(Date.now() + DAY + HOUR));
    expect(await run()).toMatchObject({ status: "left", reason: "Ordered." });
    expect((await getContact(c.id))!.tags).not.toContain("reminded");
  });

  it("goes on as ordered at a step that waits for an order", async () => {
    await live([{ type: "until", event: "order", amount: 3, unit: "days" }, { type: "change", what: "tag_add", name: "bought" }]);
    const c = await waitingForMoney("until@example.com");
    await advanceFlows();
    expect(await run()).toMatchObject({ status: "waiting", waitingFor: "order" });
    await paid(c.email);
    expect(await run()).toMatchObject({ status: "waiting", waitingFor: "!" });
    await advanceFlows();
    expect(await run()).toMatchObject({ status: "done" });
  });

  it("the rule to leave on an order acts the moment it is paid", async () => {
    await live([{ type: "wait", amount: 1, unit: "days" }, { type: "change", what: "tag_add", name: "reminded" }], { exit: { ordered: true } });
    const c = await waitingForMoney("now@example.com");
    await advanceFlows();
    await paid(c.email);
    expect(await run()).toMatchObject({ status: "left", reason: "Ordered." });
  });

  it("an old order copied from the shop for the first time ends nothing", async () => {
    await live([{ type: "until", event: "order", amount: 3, unit: "days" }]);
    const c = await makeContact({ email: "copied@example.com" });
    await cart(c.id, 2 * HOUR + 10 * MINUTE);
    await enterTimedFlows();
    await advanceFlows();
    await storeOrder(wooOrder(9, c.email, { status: "processing", date_created_gmt: gmt(-30 * DAY), date_modified_gmt: gmt(-30 * DAY) }));
    expect(await run()).toMatchObject({ status: "waiting", waitingFor: "order" });
  });

  it("an order from before that cart ends nothing when its money arrives late", async () => {
    await live([{ type: "until", event: "order", amount: 3, unit: "days" }], { exit: { ordered: true } });
    const c = await makeContact({ email: "older@example.com" });
    const old = (status: string, changed: number) => storeOrder(wooOrder(4, c.email, { status, date_created_gmt: gmt(-3 * HOUR), date_modified_gmt: gmt(changed) }));
    await old("on-hold", -3 * HOUR);
    await cart(c.id, 2 * HOUR + 10 * MINUTE);
    expect(await enterTimedFlows()).toBe(1);
    await advanceFlows();
    await old("processing", 0);
    expect(await run()).toMatchObject({ status: "waiting", waitingFor: "order" });
  });

  describe("after looking at a product", () => {
    async function looked(email: string, steps: StepInput[], rules?: Rules) {
      const f = await createFlow({ name: "Browse", trigger: { type: "browse_abandoned", hours: 2 } });
      await updateFlow(f.id, { steps, rules });
      for (const s of allSteps((await getFlow(f.id))!.steps)) if (s.type === "email") await updateCampaign(s.campaignId, { subject: "Look", blocks: [{ id: "a", type: "text", text: "Hello" }] });
      expect(await setFlowStatus(f.id, "live")).toEqual({ ok: true });
      const c = await makeContact({ email });
      await cart(c.id, 2 * HOUR + 10 * MINUTE, "product_view");
      return c;
    }

    it("no second message once the order placed right after is paid", async () => {
      const c = await looked("view@example.com", [{ type: "email" }, { type: "wait", amount: 1, unit: "days" }, { type: "email" }]);
      await storeOrder(wooOrder(1, c.email, { status: "on-hold", date_created_gmt: gmt(-2 * HOUR - 5 * MINUTE), date_modified_gmt: gmt(-2 * HOUR - 5 * MINUTE) }));
      expect(await enterTimedFlows()).toBe(1);
      await advanceFlows();
      expect(await run()).toMatchObject({ status: "waiting", step: 2 });
      await paid(c.email);
      await advanceFlows(new Date(Date.now() + DAY + HOUR));
      expect(await run()).toMatchObject({ status: "left", reason: "Ordered." });
    });

    it("an order from before they looked ends nothing when its money arrives late", async () => {
      const c = await looked("late@example.com", [{ type: "until", event: "order", amount: 3, unit: "days" }], { exit: { ordered: true } });
      const old = (status: string, changed: number) => storeOrder(wooOrder(5, c.email, { status, date_created_gmt: gmt(-3 * HOUR), date_modified_gmt: gmt(changed) }));
      await old("on-hold", -3 * HOUR);
      expect(await enterTimedFlows()).toBe(1);
      await advanceFlows();
      await old("processing", 0);
      expect(await run()).toMatchObject({ status: "waiting", waitingFor: "order" });
    });

    it("an order from before they looked does not stop it, nor count for the rule to leave", async () => {
      const c = await looked("before@example.com", [{ type: "email" }], { exit: { ordered: true } });
      await storeOrder(wooOrder(2, c.email, { status: "processing", date_created_gmt: gmt(-3 * HOUR), date_modified_gmt: gmt(-3 * HOUR) }));
      expect(await enterTimedFlows()).toBe(1);
      await advanceFlows();
      expect(await run()).toMatchObject({ status: "done" });
    });
  });
});
