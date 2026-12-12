// Flows v3: new steps, splits by what started the flow, rules for coming in and leaving, and tests with a winner.
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { controlDb, db } from "@/db";
import { contacts, flowPasses, flowRuns, flows, links, sends, siteEvents, topicOptouts, user, visitors, webhookDeliveries, webhookEndpoints } from "@/db/schema";
import { encryptSecret } from "@/lib/crypto";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { startFakeSmtp } from "./helpers/smtp";
import { wooOrder } from "./helpers/woo";
import { saveProvider } from "@/lib/providers";
import { getContact, setStatus, setTags } from "@/lib/contacts/service";
import { addTopic } from "@/lib/contacts/topics";
import { contactFlows, createFlow, flowPeople, flowStepStats, getFlow, listFlows, restartTest, setFlowStatus, takeOut, updateFlow, type StepInput } from "@/lib/flows/service";
import { advanceFlows, enterTimedFlows } from "@/lib/flows/engine";
import { nextClock } from "@/lib/flows/clock";
import { decideSplitTests } from "@/lib/flows/split-test";
import { updateCampaign } from "@/lib/campaigns/service";
import { runCampaign } from "@/lib/campaigns/send";
import { recordClick } from "@/lib/campaigns/events";
import { setQuietZone } from "@/lib/channels/settings";
import { storeOrder } from "@/lib/shop/sync";
import { trackEvent } from "@/lib/events/custom";
import { allSteps, type Rules, type Step, type Trigger } from "@/lib/flows/types";
import { stopBoss } from "@/lib/queue";

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const later = (ms: number) => new Date(Date.now() + ms);
const gmt = (ms = -HOUR) => new Date(Date.now() + ms).toISOString().slice(0, 19);
const order = (id: number, email: string, over: Record<string, unknown> = {}) => wooOrder(id, email, { status: "processing", date_created_gmt: gmt(), date_modified_gmt: gmt(), ...over });
const tagged = (tag: string) => ({ version: 1, match: "all", conditions: [{ type: "tag", op: "has", tag }] }) as never;
const anyone = { version: 1, match: "all", conditions: [] };
const GO: Trigger = { type: "tag_added", tag: "go" };
const runsOf = (contactId: string) => db.select().from(flowRuns).where(eq(flowRuns.contactId, contactId)).orderBy(flowRuns.enteredAt);
const passes = async (stepId: string) => (await db.select().from(flowPasses).where(eq(flowPasses.stepId, stepId))).map((p) => p.outcome);

describe("flows v3", () => {
  let smtp: Awaited<ReturnType<typeof startFakeSmtp>>;
  beforeEach(async () => {
    await resetDb();
    smtp = await startFakeSmtp();
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Tea Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
  });
  afterEach(() => smtp.stop());
  afterAll(stopBoss);

  async function draft(trigger: Trigger, steps: StepInput[], rules?: Rules) {
    const f = await createFlow({ name: "Flow", trigger });
    const made = await updateFlow(f.id, { steps, rules });
    for (const s of allSteps(made.steps)) if (s.type === "email") await updateCampaign(s.campaignId, { subject: `Email ${s.id}`, blocks: [{ id: "a", type: "button", label: "Look", href: "https://shop.test/a" }] as never });
    return (await getFlow(f.id))!;
  }
  async function live(trigger: Trigger, steps: StepInput[], rules?: Rules) {
    const f = await draft(trigger, steps, rules);
    expect(await setFlowStatus(f.id, "live")).toEqual({ ok: true });
    return (await getFlow(f.id))!;
  }
  const emails = (steps: Step[]) => allSteps(steps).flatMap((s) => (s.type === "email" ? [s.campaignId] : []));
  const deliver = async (f: { steps: Step[] }) => {
    for (const id of emails(f.steps)) await runCampaign(id, { sleep: async () => {} });
  };
  const start = async (email: string) => {
    const c = await makeContact({ email });
    await setTags(c.id, ["go"]);
    return c;
  };
  const member = async (email: string) => {
    const id = randomUUID();
    await controlDb.insert(user).values({ id, name: "Mia", email, role: "admin", emailVerified: true });
    return id;
  };

  describe("steps", () => {
    it("posts the person and their order to a webhook address once", async () => {
      const [ep] = await db.insert(webhookEndpoints).values({ url: "https://hooks.test/secret-path", events: ["flow.step"], secret: encryptSecret("whsec_x") }).returning();
      const f = await live({ type: "order_placed", every: true }, [{ type: "webhook", endpointId: ep.id }]);
      await makeContact({ email: "ana@example.com", fields: { city: "Split" }, tags: ["vip"] });
      await storeOrder(order(7, "ana@example.com"));
      await advanceFlows();
      // A crash after the post: the same step runs again.
      await db.update(flowRuns).set({ status: "waiting", step: 0, stepId: f.steps[0].id, nextAt: new Date() });
      await advanceFlows();
      const sent = await db.select().from(webhookDeliveries);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ endpointId: ep.id, event: "flow.step" });
      const data = (sent[0].payload as { data: Record<string, never> }).data;
      expect(data).toMatchObject({ flow: { id: f.id, name: "Flow" }, step: f.steps[0].id, contact: { email: "ana@example.com", fields: { city: "Split" }, tags: ["vip"] }, order: { number: "1007", currency: "EUR" } });
    });

    it("changes a field with personal words in it, tags, and stops a topic", async () => {
      const made = await addTopic({ name: "Offers" });
      const topic = made.ok ? made.topic.id : "";
      await live(GO, [
        { type: "change", what: "field", name: "greeting", value: "Hi {{first_name}}" },
        { type: "change", what: "field", name: "old", value: "" },
        { type: "change", what: "tag_add", name: "Welcomed" },
        { type: "change", what: "tag_remove", name: "go" },
        { type: "change", what: "topic_stop", name: topic },
      ]);
      const c = await makeContact({ email: "bo@example.com", firstName: "Bo", fields: { old: "x", keep: "y" } });
      await setTags(c.id, ["go"]);
      await advanceFlows();
      const now = (await getContact(c.id))!;
      expect(now.fields).toEqual({ keep: "y", greeting: "Hi Bo" });
      expect(now.tags).toEqual(["welcomed"]);
      expect(await db.select().from(topicOptouts)).toHaveLength(1);
    });

    it("two flows that put each other's tag on do not go round for ever", async () => {
      await live({ type: "tag_added", tag: "a" }, [{ type: "change", what: "tag_remove", name: "b" }, { type: "change", what: "tag_add", name: "b" }], { again: { mode: "always" } });
      await live({ type: "tag_added", tag: "b" }, [{ type: "change", what: "tag_remove", name: "a" }, { type: "change", what: "tag_add", name: "a" }], { again: { mode: "always" } });
      const c = await makeContact({ email: "loop@example.com" });
      await setTags(c.id, ["a"]);
      for (let i = 0; i < 8; i++) await advanceFlows();
      expect(await runsOf(c.id)).toHaveLength(2);
    });

    it("emails a person of the team once, with the contact's address and a link", async () => {
      const mia = await member("mia@example.com");
      const f = await live(GO, [{ type: "notify", memberId: mia, text: "{{first_name}} needs a call <now>" }]);
      const c = await makeContact({ email: "cy@example.com", firstName: "Cy" });
      await setTags(c.id, ["go"]);
      await advanceFlows();
      await db.update(flowRuns).set({ status: "waiting", step: 0, stepId: f.steps[0].id, nextAt: new Date() });
      await advanceFlows();
      expect(smtp.messages).toHaveLength(1);
      expect(smtp.messages[0].to).toBe("mia@example.com");
      expect(smtp.messages[0].html).toContain("Cy needs a call &lt;now&gt;");
      expect(smtp.messages[0].html).toContain(`/audience/${c.id}`);
      expect(smtp.messages[0].html).toContain("cy@example.com");
    });

    it("sends the team at most 50 of these a day for each step", async () => {
      const mia = await member("mia@example.com");
      const f = await live(GO, [{ type: "notify", memberId: mia, text: "New" }]);
      const old = await start("first@example.com");
      await advanceFlows();
      const [run] = await runsOf(old.id);
      // 49 more went out today.
      for (let i = 0; i < 49; i++) {
        const x = await makeContact();
        const [r] = await db.insert(flowRuns).values({ flowId: run.flowId, contactId: x.id, status: "done" }).returning();
        await db.insert(flowPasses).values({ runId: r.id, stepId: f.steps[0].id, outcome: "sent" });
      }
      await start("late@example.com");
      await advanceFlows();
      expect(smtp.messages).toHaveLength(1);
      expect((await passes(f.steps[0].id)).filter((o) => o === "skipped")).toHaveLength(1);
    });

    it("waits until the person orders, and goes on at once when they do", async () => {
      const f = await live(GO, [{ type: "until", event: "order", amount: 3, unit: "days" }, { type: "change", what: "tag_add", name: "on" }]);
      const buyer = await start("buyer@example.com");
      const other = await start("other@example.com");
      await advanceFlows();
      await storeOrder(order(1, "buyer@example.com", { date_created_gmt: gmt(60_000) }));
      await advanceFlows();
      expect((await getContact(buyer.id))!.tags).toContain("on");
      expect((await getContact(other.id))!.tags).not.toContain("on");
      await advanceFlows(later(3 * DAY + HOUR));
      expect((await getContact(other.id))!.tags).toContain("on");
      expect((await passes(f.steps[0].id)).sort()).toEqual(["no", "yes"]);
    });

    it("an order from before they came in does not end the wait", async () => {
      await live(GO, [{ type: "until", event: "order", amount: 3, unit: "days" }]);
      const c = await start("early@example.com");
      await advanceFlows();
      await storeOrder(order(1, "early@example.com", { date_created_gmt: gmt(-2 * HOUR) }));
      await advanceFlows();
      expect((await runsOf(c.id))[0].status).toBe("waiting");
    });

    it("waits until a click, and until a custom event with that name", async () => {
      const f = await live(GO, [{ type: "email" }, { type: "until", event: "click", amount: 2, unit: "days" }, { type: "until", event: "event", name: "Booked", amount: 2, unit: "days" }]);
      const c = await start("click@example.com");
      await advanceFlows();
      await deliver(f);
      const [send] = await db.select().from(sends);
      const [link] = await db.select().from(links);
      await recordClick(send.id, link.id);
      await advanceFlows();
      expect((await runsOf(c.id))[0]).toMatchObject({ waitingAt: f.steps[2].id, status: "waiting" });
      await trackEvent({ email: c.email, name: "other" });
      await advanceFlows();
      expect((await runsOf(c.id))[0].status).toBe("waiting");
      await trackEvent({ email: c.email, name: "booked" });
      await advanceFlows();
      expect((await runsOf(c.id))[0].status).toBe("done");
    });

    it("the clock finds the next chosen day and hour in the zone, also across a change of clocks", () => {
      const at = (iso: string, time: string, days: number[], zone = "Europe/Belgrade") => nextClock(new Date(iso), zone, time, days).toISOString();
      // Saturday 12 December 2026, 11:00 in Belgrade.
      expect(at("2026-12-12T10:00:00Z", "12:30", [1, 2, 3, 4, 5, 6, 7])).toBe("2026-12-12T11:30:00.000Z");
      expect(at("2026-12-12T10:00:00Z", "10:00", [1, 2, 3, 4, 5, 6, 7])).toBe("2026-12-13T09:00:00.000Z");
      expect(at("2026-12-12T10:00:00Z", "09:00", [1])).toBe("2026-12-14T08:00:00.000Z");
      // The same weekday, a week on, when the hour is over.
      expect(at("2026-12-12T10:00:00Z", "09:00", [6])).toBe("2026-12-19T08:00:00.000Z");
      // Summer time starts on 28 March 2027.
      expect(at("2027-03-27T12:00:00Z", "09:00", [7])).toBe("2027-03-28T07:00:00.000Z");
      // Already tomorrow there.
      expect(at("2026-12-12T20:00:00Z", "08:00", [7], "Asia/Tokyo")).toBe("2026-12-12T23:00:00.000Z");
    });

    it("when the clocks go back and an hour comes twice, takes the first one still ahead", () => {
      const next = (iso: string) => nextClock(new Date(iso), "Europe/Belgrade", "02:30", [7]).toISOString();
      expect(next("2027-10-31T00:00:00Z")).toBe("2027-10-31T00:30:00.000Z");
      expect(next("2027-10-31T00:45:00Z")).toBe("2027-10-31T01:30:00.000Z");
    });

    it("an event that happened before the wait began does not end it, however late it is reported", async () => {
      const f = await live(GO, [{ type: "until", event: "event", name: "Booked", amount: 3, unit: "days" }]);
      const c = await start("late@example.com");
      await advanceFlows();
      await trackEvent({ email: "late@example.com", name: "Booked", occurredAt: later(-DAY) });
      await advanceFlows();
      expect((await runsOf(c.id))[0]).toMatchObject({ status: "waiting", waitingAt: f.steps[0].id });
      await trackEvent({ email: "late@example.com", name: "Booked" });
      await advanceFlows();
      expect(await passes(f.steps[0].id)).toEqual(["yes"]);
    });

    it("holds people at a clock step until that time", async () => {
      await setQuietZone("UTC");
      const f = await live(GO, [{ type: "clock", at: "09:00", days: [1] }, { type: "change", what: "tag_add", name: "on" }]);
      const c = await start("clock@example.com");
      await advanceFlows();
      const [run] = await runsOf(c.id);
      expect(run.waitingAt).toBe(f.steps[0].id);
      expect(run.nextAt.getUTCDay()).toBe(1);
      expect(run.nextAt.toISOString()).toMatch(/T09:00:00/);
      await advanceFlows(new Date(run.nextAt.getTime() + 1000));
      expect((await getContact(c.id))!.tags).toContain("on");
    });
  });

  describe("splits by what started the flow", () => {
    const split = (about: Extract<StepInput, { type: "split" }>["about"]): StepInput => ({ type: "split", filter: anyone, about, yes: [{ type: "change", what: "tag_add", name: "yes" }], no: [{ type: "change", what: "tag_add", name: "no" }] });

    it("by the worth of the order and by what is in it", async () => {
      await live({ type: "order_placed", every: true }, [split({ what: "value", min: 50 })]);
      const big = await makeContact({ email: "big@example.com" });
      const small = await makeContact({ email: "small@example.com" });
      await storeOrder(order(1, big.email, { total: "50.00" }));
      await storeOrder(order(2, small.email, { total: "49.99" }));
      await advanceFlows();
      expect((await getContact(big.id))!.tags).toEqual(["yes"]);
      expect((await getContact(small.id))!.tags).toEqual(["no"]);
    });

    it("by what is in the cart now, and what it costs", async () => {
      await live({ type: "cart_abandoned", hours: 1 }, [split({ what: "product", text: "oolong" }), { type: "split", filter: anyone, about: { what: "value", min: 30 }, yes: [{ type: "change", what: "tag_add", name: "dear" }], no: [] }]);
      const c = await makeContact({ email: "cart@example.com" });
      const [v] = await db.insert(visitors).values({ id: randomUUID(), contactId: c.id }).returning();
      const put = (kind: "add_to_cart" | "remove_from_cart", id: string, name: string, price: number, ago: number) => db.insert(siteEvents).values({ visitorId: v.id, contactId: c.id, kind, url: "https://shop.test/x", product: { id, name, price }, createdAt: new Date(Date.now() - ago) });
      await put("add_to_cart", "1", "Milk Oolong", 20, 3 * HOUR);
      await put("add_to_cart", "2", "Teapot", 25, 2.5 * HOUR);
      await put("remove_from_cart", "2", "Teapot", 25, 2 * HOUR);
      await enterTimedFlows();
      await advanceFlows();
      expect((await getContact(c.id))!.tags).toEqual(["yes"]);
    });

    it("by a property of the event", async () => {
      await live({ type: "event", name: "Quiz" }, [split({ what: "property", name: "score", op: "at_least", value: "7" })]);
      const c = await makeContact({ email: "quiz@example.com" });
      const d = await makeContact({ email: "low@example.com" });
      await trackEvent({ email: c.email, name: "quiz", properties: { score: 8 } });
      await trackEvent({ email: d.email, name: "quiz", properties: { score: "many" } });
      await advanceFlows();
      expect((await getContact(c.id))!.tags).toEqual(["yes"]);
      expect((await getContact(d.id))!.tags).toEqual(["no"]);
    });

    it("is refused for a start that has no such thing", async () => {
      const f = await draft(GO, [split({ what: "value", min: 50 })]);
      expect(await setFlowStatus(f.id, "live")).toMatchObject({ ok: false, error: expect.stringMatching(/^Step 1: /) });
    });
  });

  describe("rules", () => {
    it("only people who match come in, and the others are in no number and may come later", async () => {
      const f = await live({ type: "order_placed" }, [{ type: "wait", amount: 1, unit: "days" }], { about: { what: "value", min: 50 } });
      const c = await makeContact({ email: "two@example.com" });
      await storeOrder(order(1, c.email, { total: "10.00" }));
      await advanceFlows();
      expect((await runsOf(c.id))[0].status).toBe("skipped");
      expect((await listFlows()).find((x) => x.id === f.id)).toMatchObject({ entered: 0, waiting: 0, left: 0, done: 0 });
      expect(await contactFlows(c.id)).toEqual([]);
      await storeOrder(order(2, c.email, { total: "60.00" }));
      await advanceFlows();
      expect((await listFlows()).find((x) => x.id === f.id)).toMatchObject({ entered: 1, waiting: 1 });
    });

    it("an order that does not count does not use up the one time for the next order, which does", async () => {
      const f = await live({ type: "order_placed" }, [{ type: "change", what: "tag_add", name: "big" }], { about: { what: "value", min: 50 } });
      await makeContact({ email: "two@example.com" });
      // Both arrive before the worker's next round.
      await storeOrder(order(1, "two@example.com", { total: "10.00" }));
      await storeOrder(order(2, "two@example.com", { total: "90.00" }));
      await advanceFlows();
      const [c] = await db.select().from(contacts).where(eq(contacts.email, "two@example.com"));
      expect((await runsOf(c.id)).filter((x) => x.flowId === f.id).map((x) => x.status).sort()).toEqual(["done", "skipped"]);
      expect((await getContact(c.id))!.tags).toEqual(["big"]);
    });

    it("an event that does not count does not stand in the way of the next one", async () => {
      await live({ type: "event", name: "Plan" }, [{ type: "change", what: "tag_add", name: "pro" }], { about: { what: "property", name: "plan", op: "is", value: "pro" } });
      const c = await makeContact({ email: "plan@example.com" });
      await trackEvent({ email: "plan@example.com", name: "Plan", properties: { plan: "free" } });
      await trackEvent({ email: "plan@example.com", name: "Plan", properties: { plan: "pro" } });
      await advanceFlows();
      expect((await getContact(c.id))!.tags).toEqual(["pro"]);
    });

    it("a filter on who comes in is looked at when they do", async () => {
      await live(GO, [{ type: "change", what: "tag_add", name: "in" }], { only: tagged("vip") });
      const no = await start("no@example.com");
      const yes = await makeContact({ email: "yes@example.com" });
      await setTags(yes.id, ["vip", "go"]);
      await advanceFlows();
      expect((await getContact(no.id))!.tags).not.toContain("in");
      expect((await getContact(yes.id))!.tags).toContain("in");
      // The tag comes off and on again, now as a VIP: the first time did not count.
      await setTags(no.id, ["vip"]);
      await setTags(no.id, ["vip", "go"]);
      await advanceFlows();
      expect((await getContact(no.id))!.tags).toContain("in");
    });

    it("an order takes people out at once, but not the order that brought them in", async () => {
      await live(GO, [{ type: "wait", amount: 5, unit: "days" }], { exit: { ordered: true } });
      await live({ type: "order_placed", every: true }, [{ type: "wait", amount: 5, unit: "days" }], { exit: { ordered: true } });
      const c = await start("exit@example.com");
      await advanceFlows();
      await storeOrder(order(1, c.email, { date_created_gmt: gmt(60_000) }));
      const byTag = (await runsOf(c.id)).find((r) => !r.entryKey.startsWith("order:"));
      expect(byTag).toMatchObject({ status: "left", reason: "Ordered." });
      const byOrder = (await runsOf(c.id)).find((r) => r.entryKey.startsWith("order:"));
      expect(byOrder!.status).toBe("waiting");
    });

    it("people who match the way out leave at the next step", async () => {
      await live(GO, [{ type: "wait", amount: 1, unit: "days" }, { type: "change", what: "tag_add", name: "late" }], { exit: { filter: tagged("done") } });
      const c = await start("out@example.com");
      await advanceFlows();
      await setTags(c.id, ["go", "done"]);
      await advanceFlows(later(DAY + HOUR));
      expect((await runsOf(c.id))[0].status).toBe("left");
      expect((await getContact(c.id))!.tags).not.toContain("late");
    });

    it("comes again always, once, or after some days", async () => {
      const step: StepInput[] = [{ type: "change", what: "tag_remove", name: "nothing" }];
      const always = await live(GO, step, { again: { mode: "always" } });
      const days = await live(GO, step, { again: { mode: "days", days: 10 } });
      const usual = await live(GO, step);
      const once = await live({ type: "event", name: "x" }, step, { again: { mode: "once" } });
      const c = await makeContact({ email: "again@example.com" });
      const twice = async () => {
        await setTags(c.id, []);
        await setTags(c.id, ["go"]);
        await trackEvent({ email: c.email, name: "x" });
        await advanceFlows();
      };
      await twice();
      await twice();
      const n = async (id: string) => (await db.select().from(flowRuns).where(eq(flowRuns.flowId, id))).length;
      expect([await n(always.id), await n(days.id), await n(usual.id), await n(once.id)]).toEqual([2, 1, 1, 1]);
      await db.update(flowRuns).set({ enteredAt: new Date(Date.now() - 11 * DAY) });
      await twice();
      expect([await n(always.id), await n(days.id), await n(usual.id), await n(once.id)]).toEqual([3, 2, 1, 1]);
    });

    it("a start that is checked by the clock keeps to the rules too", async () => {
      const f = await live({ type: "cart_abandoned", hours: 1 }, [{ type: "change", what: "tag_add", name: "x" }], { again: { mode: "once" } });
      const c = await makeContact({ email: "carts@example.com" });
      const [v] = await db.insert(visitors).values({ id: randomUUID(), contactId: c.id }).returning();
      for (const ago of [5, 2]) {
        await db.insert(siteEvents).values({ visitorId: v.id, contactId: c.id, kind: "add_to_cart", url: "https://shop.test/x", product: { id: String(ago), name: "Tea" }, createdAt: new Date(Date.now() - ago * HOUR) });
        await enterTimedFlows();
        await advanceFlows();
      }
      expect(await db.select().from(flowRuns).where(eq(flowRuns.flowId, f.id))).toHaveLength(1);
    });

    it("sends the emails again to someone who comes again", async () => {
      const f = await live(GO, [{ type: "email" }], { again: { mode: "always" } });
      const c = await makeContact({ email: "more@example.com" });
      for (let i = 0; i < 2; i++) {
        await setTags(c.id, []);
        await setTags(c.id, ["go"]);
        await advanceFlows();
        await deliver(f);
      }
      expect(smtp.messages).toHaveLength(2);
    });

    it("cleans what it is given: empty filters go, nonsense is refused", async () => {
      const f = await createFlow({ name: "R", trigger: GO });
      expect((await updateFlow(f.id, { rules: { only: anyone as never, exit: { filter: anyone as never } } })).rules).toEqual({});
      await expect(updateFlow(f.id, { rules: { again: { mode: "days", days: 0 } } })).rejects.toThrow();
    });
  });

  describe("testing two ways", () => {
    const test = (people = 20, metric: "opens" | "clicks" | "orders" = "opens"): StepInput => ({ type: "split", filter: anyone, percent: 50, test: { metric, people }, yes: [{ type: "email" }], no: [{ type: "email" }] });
    /** `n` people who took a branch four days ago, `good` of whom opened. */
    async function took(f: { id: string; steps: Step[] }, outcome: "yes" | "no", n: number, good: number, ago = 4 * DAY) {
      const s = f.steps[0] as Extract<Step, { type: "split" }>;
      const campaignId = (s[outcome][0] as Extract<Step, { type: "email" }>).campaignId;
      for (let i = 0; i < n; i++) {
        const c = await makeContact();
        const [r] = await db.insert(flowRuns).values({ flowId: f.id, contactId: c.id, status: "done" }).returning();
        await db.insert(flowPasses).values({ runId: r.id, stepId: s.id, outcome, at: new Date(Date.now() - ago) });
        await db.insert(sends).values({ campaignId, contactId: c.id, email: c.email, status: "sent", firstOpenedAt: i < good ? new Date() : null });
      }
    }
    const since = (f: { id: string }) => db.execute(sql`update flows set tests = (select jsonb_object_agg(key, value || '{"since":"2020-01-01T00:00:00Z"}') from jsonb_each(tests)) where id = ${f.id}`);

    it("picks the clearly better branch and sends everyone new there", async () => {
      const f = await live(GO, [test()]);
      await since(f);
      await took(f, "yes", 20, 2);
      await took(f, "no", 20, 14);
      await decideSplitTests();
      expect(Object.values((await getFlow(f.id))!.tests)[0]).toMatchObject({ winner: "no" });
      for (let i = 0; i < 6; i++) await start(`new${i}@example.com`);
      await advanceFlows();
      const fresh = await db.execute<{ outcome: string }>(sql`select p.outcome from flow_passes p join flow_runs r on r.id = p.run_id join contacts c on c.id = r.contact_id where c.email like 'new%' and p.step_id = ${f.steps[0].id}`);
      expect(fresh.rows.map((r) => r.outcome)).toEqual(Array(6).fill("no"));
    });

    it("waits while there are too few people, while they are too fresh, and while it could be luck", async () => {
      const f = await live(GO, [test()]);
      await since(f);
      await took(f, "yes", 20, 10);
      await took(f, "no", 19, 2);
      await took(f, "no", 5, 0, DAY);
      await decideSplitTests();
      const winner = async () => Object.values((await getFlow(f.id))!.tests)[0].winner;
      expect(await winner()).toBeUndefined();
      await took(f, "no", 1, 1);
      await db.execute(sql`update sends set first_opened_at = now() where campaign_id = ${(f.steps[0] as Extract<Step, { type: "split" }>).no.map((s) => (s as { campaignId: string }).campaignId)[0]} and id in (select id from sends where campaign_id = ${(f.steps[0] as Extract<Step, { type: "split" }>).no.map((s) => (s as { campaignId: string }).campaignId)[0]} limit 9)`);
      await decideSplitTests();
      expect(await winner()).toBeUndefined();
      // Four times as many, and still close: the higher one wins.
      await took(f, "yes", 60, 31);
      await took(f, "no", 60, 30);
      await decideSplitTests();
      expect(await winner()).toBe("yes");
    });

    it("starts over when the share changes or the owner asks, not when something else does", async () => {
      const f = await live(GO, [test()]);
      await setFlowStatus(f.id, "paused");
      const id = f.steps[0].id;
      const won = () => db.update(flows).set({ tests: { [id]: { since: "2020-01-01T00:00:00Z", winner: "yes", at: "2020-02-01T00:00:00Z" } } }).where(eq(flows.id, f.id));
      await won();
      expect((await updateFlow(f.id, { steps: [...f.steps, { type: "wait", amount: 1, unit: "days" }] })).tests[id].winner).toBe("yes");
      expect((await updateFlow(f.id, { steps: [{ ...(f.steps[0] as object), percent: 30 } as StepInput] })).tests[id].winner).toBeUndefined();
      await won();
      await restartTest(f.id, id);
      expect((await getFlow(f.id))!.tests[id].winner).toBeUndefined();
      expect((await updateFlow(f.id, { steps: [] })).tests).toEqual({});
    });

    it("needs an email in both branches when opens decide", async () => {
      const f = await draft(GO, [{ type: "split", filter: anyone, percent: 50, test: { metric: "opens", people: 20 }, yes: [{ type: "email" }], no: [{ type: "wait", amount: 1, unit: "days" }] }]);
      expect(await setFlowStatus(f.id, "live")).toMatchObject({ ok: false, error: expect.stringMatching(/^Step 1: /) });
    });
  });

  describe("numbers", () => {
    it("each step knows how many came, who waits there, and what its email brought", async () => {
      const f = await live(GO, [{ type: "email" }, { type: "split", filter: tagged("vip"), yes: [{ type: "wait", amount: 2, unit: "days" }], no: [] }, { type: "change", what: "tag_add", name: "end" }]);
      const a = await start("a@example.com");
      const b = await makeContact({ email: "b@example.com" });
      await setTags(b.id, ["vip", "go"]);
      await advanceFlows();
      await deliver(f);
      const [send] = await db.select().from(sends).where(eq(sends.contactId, a.id));
      const [link] = await db.select().from(links);
      await recordClick(send.id, link.id);
      await storeOrder(order(1, a.email, { date_created_gmt: gmt(60_000), total: "40.00", currency: "EUR" }));
      const split = f.steps[1] as Extract<Step, { type: "split" }>;
      const s = await flowStepStats(f.id);
      expect(s[f.steps[0].id]).toMatchObject({ came: 2, waiting: 0, sent: 2, opened: 1, clicked: 1, orders: 1, revenueCents: 4000 });
      expect(s[split.id]).toMatchObject({ came: 2, yes: 1, no: 1 });
      expect(s[split.yes[0].id]).toMatchObject({ came: 1, waiting: 1 });
      expect(s[f.steps[2].id]).toMatchObject({ came: 1, waiting: 0 });
      const people = await flowPeople(f.id, split.yes[0].id);
      expect(people).toMatchObject([{ email: "b@example.com" }]);
      await takeOut(f.id, people[0].runId);
      expect(await flowPeople(f.id, split.yes[0].id)).toEqual([]);
      expect((await runsOf(b.id))[0]).toMatchObject({ status: "left", reason: "Taken out by you." });
      await advanceFlows(later(3 * DAY));
      expect((await getContact(b.id))!.tags).not.toContain("end");
    });
  });

  it("refuses to turn on a flow that names someone or something that is gone", async () => {
    for (const s of [{ type: "notify", memberId: randomUUID(), text: "Hi" }, { type: "webhook", endpointId: randomUUID() }, { type: "change", what: "topic_stop", name: randomUUID() }] as StepInput[]) {
      const f = await draft(GO, [s]);
      expect(await setFlowStatus(f.id, "live"), s.type).toMatchObject({ ok: false, error: expect.stringMatching(/^Step 1: /) });
    }
  });

  it("skips a step whose address or team member went away meanwhile", async () => {
    const mia = await member("mia@example.com");
    await live(GO, [{ type: "notify", memberId: mia, text: "Hi" }, { type: "change", what: "tag_add", name: "on" }]);
    await controlDb.delete(user).where(eq(user.id, mia));
    const c = await start("gone@example.com");
    await setStatus(c.id, "unsubscribed");
    await advanceFlows();
    expect((await db.select().from(contacts).where(eq(contacts.id, c.id)))[0].status).toBe("unsubscribed");
    expect((await getContact(c.id))!.tags).toContain("on");
    expect(smtp.messages).toHaveLength(0);
  });
});
