// Flows v2: branches, triggers that come back, and discount codes.
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, contacts, flowRuns, flows, siteEvents, visitors, type CouponSettings } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { startFakeSmtp } from "./helpers/smtp";
import { startFakeWoo, wooOrder, WOO_KEY, WOO_SECRET } from "./helpers/woo";
import { SHOPIFY_ID, SHOPIFY_SECRET, startFakeShopify, startFakeVendure, VENDURE_KEY } from "./helpers/shops";
import { saveProvider } from "@/lib/providers";
import { setTags } from "@/lib/contacts/service";
import { createFlow, getFlow, setFlowStatus, updateFlow, type StepInput } from "@/lib/flows/service";
import { advanceFlows, enterTimedFlows } from "@/lib/flows/engine";
import { createCampaign, getCampaign, updateCampaign } from "@/lib/campaigns/service";
import { runCampaign, startCampaign } from "@/lib/campaigns/send";
import { connectShop } from "@/lib/shop/connection";
import { storeOrder } from "@/lib/shop/sync";
import { trackEvent } from "@/lib/events/custom";
import { allSteps, stepAfter, type Trigger } from "@/lib/flows/types";
import { stopBoss } from "@/lib/queue";

const HOUR = 3600_000;
const vip = { version: 1, match: "all", conditions: [{ type: "tag", op: "has", tag: "vip" }] };
const runsOf = async (contactId: string) => db.select().from(flowRuns).where(eq(flowRuns.contactId, contactId)).orderBy(flowRuns.enteredAt);

describe("flows v2", () => {
  let smtp: Awaited<ReturnType<typeof startFakeSmtp>>;
  const stops: (() => Promise<void>)[] = [];
  beforeEach(async () => {
    await resetDb();
    smtp = await startFakeSmtp();
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Tea Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
  });
  afterEach(async () => {
    await smtp.stop();
    while (stops.length) await stops.pop()!();
  });
  afterAll(stopBoss);
  const deliver = (id: string) => runCampaign(id, { sleep: async () => {} });

  /** A live flow with these steps; every email step gets a subject of its own name. */
  async function live(trigger: Trigger, steps: StepInput[]) {
    const f = await createFlow({ name: "Flow", trigger });
    const made = await updateFlow(f.id, { steps });
    for (const s of allSteps(made.steps)) if (s.type === "email") await updateCampaign(s.campaignId, { subject: `Email ${s.id}`, blocks: [{ id: "a", type: "text", text: "Hello" }] });
    expect(await setFlowStatus(f.id, "live")).toEqual({ ok: true });
    return (await getFlow(f.id))!;
  }
  const emailIds = (f: { steps: StepInput[] | ReturnType<typeof allSteps> }) => allSteps(f.steps as never).flatMap((s) => (s.type === "email" ? [s.campaignId] : []));
  async function deliverAll(f: { steps: unknown }) {
    for (const id of emailIds(f as never)) await deliver(id);
  }

  describe("branches", () => {
    it("a split sends each person down their own branch, then both carry on after it", async () => {
      const f = await live({ type: "tag_added", tag: "joined" }, [
        { type: "split", filter: vip, yes: [{ type: "email" }], no: [{ type: "wait", amount: 1, unit: "hours" }, { type: "email" }] },
        { type: "email" },
      ]);
      const split = f.steps[0];
      if (split.type !== "split") throw new Error("no split");
      const [yesEmail, noEmail, after] = [split.yes[0], split.no[1], f.steps[1]].map((s) => (s.type === "email" ? s.campaignId : ""));
      const a = await makeContact({ email: "vip@example.com" });
      const b = await makeContact({ email: "plain@example.com" });
      await setTags(a.id, ["vip", "joined"]);
      await setTags(b.id, ["joined"]);
      await advanceFlows();
      await deliverAll(f);
      const got = () => smtp.messages.map((m) => [m.to, m.subject]).sort();
      expect(got()).toEqual([["vip@example.com", `Email ${split.yes[0].id}`], ["vip@example.com", `Email ${f.steps[1].id}`]].sort());
      expect((await runsOf(a.id))[0]).toMatchObject({ status: "done" });
      expect((await runsOf(b.id))[0]).toMatchObject({ status: "waiting", stepId: split.no[1].id });
      await advanceFlows(new Date(Date.now() + HOUR + 60_000));
      await deliverAll(f);
      expect(smtp.messages.filter((m) => m.to === "plain@example.com").map((m) => m.subject)).toEqual([`Email ${split.no[1].id}`, `Email ${f.steps[1].id}`]);
      expect([yesEmail, noEmail, after].every(Boolean)).toBe(true);
    });

    it("knows what comes after each step, at the end of a branch too", () => {
      const steps = [
        { id: "s", type: "split" as const, filter: vip as never, yes: [{ id: "y1", type: "wait" as const, amount: 1, unit: "hours" as const }], no: [] },
        { id: "z", type: "wait" as const, amount: 1, unit: "hours" as const },
      ];
      expect(stepAfter(steps, "y1")).toBe("z");
      expect(stepAfter(steps, "z")).toBe("");
      expect(stepAfter(steps, "gone")).toBeNull();
    });

    it("a run from before branches carries on from its old place", async () => {
      const f = await live({ type: "tag_added", tag: "joined" }, [{ type: "wait", amount: 1, unit: "hours" }, { type: "email" }]);
      const c = await makeContact({ email: "old@example.com" });
      await db.insert(flowRuns).values({ flowId: f.id, contactId: c.id, step: 1, stepId: null });
      await advanceFlows();
      await deliverAll(f);
      expect(smtp.messages.map((m) => m.to)).toEqual(["old@example.com"]);
    });

    it("refuses branches deeper than three, and checks every email in every branch before going live", async () => {
      const deep = (n: number): StepInput => (n === 0 ? { type: "wait", amount: 1, unit: "hours" } : { type: "split", filter: vip, yes: [deep(n - 1)], no: [] });
      const f = await createFlow({ name: "Deep", trigger: { type: "subscribed" } });
      await expect(updateFlow(f.id, { steps: [deep(4)] })).rejects.toThrow("Branches can go at most 3 deep.");
      await updateFlow(f.id, { steps: [{ type: "split", filter: vip, yes: [{ type: "email" }], no: [] }] });
      expect(await setFlowStatus(f.id, "live")).toEqual({ ok: false, error: "Step 1, yes branch, step 1: the email needs a subject line." });
    });
  });

  describe("triggers that come back", () => {
    async function cart(contactId: string, hoursAgo: number, kind: "add_to_cart" | "product_view" = "add_to_cart") {
      const visitorId = randomUUID();
      await db.insert(visitors).values({ id: visitorId, contactId });
      const [e] = await db
        .insert(siteEvents)
        .values({ visitorId, contactId, kind, url: "https://shop.example.com/p/tea", product: { id: "tea-1", name: "Tea", price: 12 }, createdAt: new Date(Date.now() - hoursAgo * HOUR) })
        .returning();
      return e;
    }

    it("abandoned cart: once per cart, not after an order, and not for old carts", async () => {
      const f = await live({ type: "cart_abandoned", hours: 2 }, [{ type: "email" }]);
      const a = await makeContact({ email: "a@example.com" });
      const b = await makeContact({ email: "b@example.com" });
      const old = await makeContact({ email: "old@example.com" });
      await cart(a.id, 3);
      await cart(b.id, 3);
      await cart(old.id, 24 * 8);
      await storeOrder(wooOrder(1, "b@example.com", { date_created_gmt: new Date(Date.now() - HOUR).toISOString().slice(0, 19), status: "processing" }));
      await enterTimedFlows();
      await enterTimedFlows();
      expect((await db.select().from(flowRuns)).map((r) => r.contactId)).toEqual([a.id]);
      const fresh = await cart(a.id, 1); // too fresh yet
      await enterTimedFlows();
      expect(await runsOf(a.id)).toHaveLength(1);
      await advanceFlows();
      expect((await runsOf(a.id))[0].status).toBe("done");
      await db.update(siteEvents).set({ createdAt: new Date(Date.now() - 3 * HOUR) }).where(eq(siteEvents.id, fresh.id));
      await enterTimedFlows();
      expect((await runsOf(a.id)).map((r) => r.entryKey)).toEqual([expect.stringMatching(/^cart:/), `cart:${fresh.id}`]);
      expect(f.id).toBeTruthy();
    });

    it("nobody is in the same flow twice at the same time", async () => {
      await live({ type: "cart_abandoned", hours: 1 }, [{ type: "wait", amount: 3, unit: "days" }, { type: "email" }]);
      const a = await makeContact({ email: "a@example.com" });
      await cart(a.id, 5);
      await enterTimedFlows();
      await cart(a.id, 2);
      await enterTimedFlows();
      expect(await runsOf(a.id)).toHaveLength(1);
    });

    it("abandoned browsing: a product view with no cart and no order after it, once a day", async () => {
      await live({ type: "browse_abandoned", hours: 1 }, [{ type: "email" }]);
      const looked = await makeContact({ email: "looked@example.com" });
      const carted = await makeContact({ email: "carted@example.com" });
      await cart(looked.id, 2, "product_view");
      await cart(looked.id, 3, "product_view");
      await cart(carted.id, 3, "product_view");
      await cart(carted.id, 2);
      await enterTimedFlows();
      expect((await db.select().from(flowRuns)).map((r) => [r.contactId, r.entryKey])).toEqual([[looked.id, expect.stringMatching(/^browse:\d{4}-\d\d-\d\d$/)]]);
    });

    it("a date: birthdays from a field and signup anniversaries, once a year, days before if asked", async () => {
      const now = new Date("2026-12-09T09:00:00Z");
      await live({ type: "date", field: "birthday", daysBefore: 2 }, [{ type: "email" }]);
      const yes = await makeContact({ email: "yes@example.com", fields: { birthday: "1990-12-11" } });
      const short = await makeContact({ email: "short@example.com", fields: { birthday: "12-11" } });
      await makeContact({ email: "no@example.com", fields: { birthday: "1990-12-12" } });
      await makeContact({ email: "bad@example.com", fields: { birthday: "soon" } });
      await enterTimedFlows(now);
      await enterTimedFlows(now);
      expect((await db.select().from(flowRuns)).map((r) => [r.contactId, r.entryKey]).sort()).toEqual([[yes.id, "date:2026"], [short.id, "date:2026"]].sort());
    });

    it("a date: the anniversary of signing up, not on the day itself", async () => {
      const now = new Date("2026-12-09T09:00:00Z");
      await live({ type: "date", field: "created_at", daysBefore: 0 }, [{ type: "email" }]);
      const anniversary = await makeContact({ email: "a@example.com" });
      const today = await makeContact({ email: "today@example.com" });
      await db.update(contacts).set({ createdAt: new Date("2025-12-09T15:00:00Z") }).where(eq(contacts.id, anniversary.id));
      await db.update(contacts).set({ createdAt: new Date("2026-12-09T08:00:00Z") }).where(eq(contacts.id, today.id));
      await enterTimedFlows(now);
      expect((await db.select().from(flowRuns)).map((r) => r.contactId)).toEqual([anniversary.id]);
    });

    it("a custom event enters at once, every time it happens", async () => {
      await live({ type: "event", name: "Started trial" }, [{ type: "wait", amount: 1, unit: "minutes" }]);
      const c = await makeContact({ email: "trial@example.com" });
      const e1 = await trackEvent({ email: c.email, name: "Started trial" });
      await trackEvent({ email: c.email, name: "Other" });
      await trackEvent({ email: "stranger@example.com", name: "Started trial" });
      expect((await runsOf(c.id)).map((r) => r.entryKey)).toEqual([`event:${e1.ok ? e1.event.id : ""}`]);
      await advanceFlows(new Date(Date.now() + 2 * 60_000));
      await advanceFlows(new Date(Date.now() + 4 * 60_000));
      const e2 = await trackEvent({ email: c.email, name: "Started trial" });
      expect((await runsOf(c.id)).map((r) => r.entryKey)).toEqual([`event:${e1.ok ? e1.event.id : ""}`, `event:${e2.ok ? e2.event.id : ""}`]);
    });

    it("a person who comes back in gets the flow's email again, once per occasion", async () => {
      const f = await live({ type: "event", name: "Started trial" }, [{ type: "email" }]);
      const c = await makeContact({ email: "again@example.com" });
      await trackEvent({ email: c.email, name: "Started trial" });
      await advanceFlows();
      await deliverAll(f);
      await advanceFlows(); // a crash and a second round send nothing twice
      await deliverAll(f);
      expect(smtp.messages).toHaveLength(1);
      await trackEvent({ email: c.email, name: "Started trial" });
      await advanceFlows();
      await deliverAll(f);
      expect(smtp.messages.map((m) => m.to)).toEqual(["again@example.com", "again@example.com"]);
    });

    it("events dated more than 7 days back start no flow", async () => {
      await live({ type: "event", name: "Started trial" }, [{ type: "wait", amount: 1, unit: "days" }]);
      const c = await makeContact({ email: "old@example.com" });
      await trackEvent({ email: c.email, name: "Started trial", occurredAt: new Date(Date.now() - 8 * 24 * HOUR) });
      expect(await runsOf(c.id)).toHaveLength(0);
    });

    it("two events at the same moment put a person in the flow once", async () => {
      await live({ type: "event", name: "Started trial" }, [{ type: "wait", amount: 1, unit: "days" }]);
      const c = await makeContact({ email: "twice@example.com" });
      await Promise.all(Array.from({ length: 6 }, () => trackEvent({ email: c.email, name: "Started trial" })));
      expect((await runsOf(c.id)).filter((r) => r.status === "waiting")).toHaveLength(1);
    });

    it("the old triggers still let a person in once only", async () => {
      await live({ type: "tag_added", tag: "joined" }, [{ type: "wait", amount: 1, unit: "minutes" }]);
      const c = await makeContact({ email: "x@example.com" });
      await setTags(c.id, ["joined"]);
      await advanceFlows(new Date(Date.now() + 2 * 60_000));
      await setTags(c.id, []);
      await setTags(c.id, ["joined"]);
      expect(await runsOf(c.id)).toHaveLength(1);
    });
  });

  describe("discount codes", () => {
    const tenOff = { type: "percent" as const, amount: 10, days: 14 };
    async function woo() {
      const w = await startFakeWoo();
      stops.push(w.stop);
      expect(await connectShop({ url: w.url, key: WOO_KEY, secret: WOO_SECRET })).toEqual({ ok: true });
      return w;
    }
    async function email(coupon: CouponSettings = tenOff) {
      await makeContact({ email: "buyer@example.com" });
      const c = await createCampaign("Sale");
      return updateCampaign(c.id, { subject: "Sale", blocks: [{ id: "a", type: "text", text: "Your code: {{coupon}}" }], coupon });
    }

    it("makes one code in WooCommerce when sending starts, and puts it in the email", async () => {
      const w = await woo();
      const c = await email();
      expect(w.state.coupons).toHaveLength(0);
      expect(await startCampaign(c.id)).toMatchObject({ ok: true });
      const code = (await getCampaign(c.id))!.couponCode!;
      expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{6}$/);
      expect(w.state.coupons).toEqual([expect.objectContaining({ code, discount_type: "percent", amount: "10", usage_limit_per_user: 1, date_expires_gmt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) })]);
      await deliver(c.id);
      expect(smtp.messages[0].html).toContain(`Your code: ${code}`);
    });

    it("makes the code in Shopify, as a basic discount used once per customer", async () => {
      const s = await startFakeShopify();
      stops.push(s.stop);
      await connectShop({ platform: "shopify", url: s.url, key: SHOPIFY_ID, secret: SHOPIFY_SECRET });
      const c = await email({ type: "fixed", amount: 5, days: 7 });
      expect(await startCampaign(c.id)).toMatchObject({ ok: true });
      const code = (await getCampaign(c.id))!.couponCode!;
      expect(s.state.discounts).toEqual([
        expect.objectContaining({ code, appliesOncePerCustomer: true, customerGets: { value: { discountAmount: { amount: "5.00", appliesOnEachItem: false } }, items: { all: true } }, context: { all: "ALL" } }),
      ]);
    });

    it("refuses to send without a code to show, without a shop, or with a shop that cannot make codes", async () => {
      await makeContact({ email: "buyer@example.com" });
      const bare = await updateCampaign((await createCampaign("Bare")).id, { subject: "Sale", blocks: [{ id: "a", type: "text", text: "Code: {{coupon}}" }] });
      expect(await startCampaign(bare.id)).toEqual({ ok: false, error: "This email shows {{coupon}}, but has no discount code. Add one under Setup, or take {{coupon}} out." });
      const c = await updateCampaign((await createCampaign("Sale")).id, { subject: "Sale", coupon: tenOff });
      expect(await startCampaign(c.id)).toEqual({ ok: false, error: "Connect a WooCommerce or Shopify shop first: the discount code is made in your shop." });
      const v = await startFakeVendure();
      stops.push(v.stop);
      await connectShop({ platform: "vendure", url: v.url, key: "", secret: VENDURE_KEY });
      expect(await startCampaign(c.id)).toEqual({ ok: false, error: "Discount codes work with WooCommerce and Shopify shops for now." });
      expect((await getCampaign(c.id))!.status).toBe("draft");
      expect(smtp.messages).toHaveLength(0);
    });

    it("a flow email's code does not run out: people enter for months", async () => {
      const w = await woo();
      const f = await createFlow({ name: "Welcome", trigger: { type: "subscribed" } });
      const step = (await updateFlow(f.id, { steps: [{ type: "email" }] })).steps[0];
      if (step.type !== "email") throw new Error("no email");
      await updateCampaign(step.campaignId, { subject: "Welcome", blocks: [{ id: "a", type: "text", text: "{{coupon}}" }], coupon: tenOff });
      expect(await setFlowStatus(f.id, "live")).toEqual({ ok: true });
      expect(w.state.coupons[0].date_expires_gmt ?? null).toBeNull();
      expect(w.state.coupons[0].date_expires ?? null).toBeNull();
    });

    it("WooCommerce gets the end of a campaign's code in UTC", async () => {
      const w = await woo();
      const c = await email();
      await startCampaign(c.id);
      expect(w.state.coupons[0]).toMatchObject({ date_expires_gmt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/) });
      expect(w.state.coupons[0].date_expires).toBeUndefined();
    });

    it("a scheduled campaign without a code cannot come to show {{coupon}} or get a discount", async () => {
      const w = await woo();
      await makeContact({ email: "buyer@example.com" });
      const c = await updateCampaign((await createCampaign("Later")).id, { subject: "Later", blocks: [{ id: "a", type: "text", text: "Hello" }] });
      expect(await startCampaign(c.id, { at: new Date(Date.now() + 60_000) })).toMatchObject({ ok: true });
      const again = "This campaign is scheduled without a discount code. Cancel the schedule, add the code, and schedule it again: the code is made then.";
      await expect(updateCampaign(c.id, { blocks: [{ id: "a", type: "text", text: "Code {{coupon}}" }] })).rejects.toThrow(again);
      await expect(updateCampaign(c.id, { subject: "Your {{ coupon }}" })).rejects.toThrow(again);
      await expect(updateCampaign(c.id, { coupon: tenOff })).rejects.toThrow(again);
      await updateCampaign(c.id, { subject: "Later, still" }); // other edits are fine
      expect(w.state.coupons).toHaveLength(0);
    });

    it("a flow email's code is made when the flow is turned on", async () => {
      const w = await woo();
      const f = await createFlow({ name: "Welcome", trigger: { type: "subscribed" } });
      const made = await updateFlow(f.id, { steps: [{ type: "email" }] });
      const step = made.steps[0];
      if (step.type !== "email") throw new Error("no email");
      await updateCampaign(step.campaignId, { subject: "Welcome", blocks: [{ id: "a", type: "text", text: "{{coupon}}" }], coupon: tenOff });
      expect(await setFlowStatus(f.id, "live")).toEqual({ ok: true });
      expect(w.state.coupons).toHaveLength(1);
      await setFlowStatus(f.id, "paused");
      await setFlowStatus(f.id, "live");
      expect(w.state.coupons).toHaveLength(1); // the same code stays
      await setFlowStatus(f.id, "paused");
      // The editor saves the whole settings again: the same settings are fine, other ones are refused.
      await updateCampaign(step.campaignId, { coupon: { days: 14, type: "percent", amount: 10 } });
      await expect(updateCampaign(step.campaignId, { coupon: { ...tenOff, amount: 20 } })).rejects.toThrow("already made in your shop");
      const [row] = await db.select().from(campaigns).where(eq(campaigns.id, step.campaignId));
      expect(row.couponCode).toBe(w.state.coupons[0].code);
      expect((await db.select().from(flows)).length).toBe(1);
    });
  });
});
