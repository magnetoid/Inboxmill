// What keeps a flow in order when something goes wrong: steps that fail, a flow that is paused while people are under way, and turning it on again.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, flowPasses, flowRuns, flows, messages, sends } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { startFakeSmtp } from "./helpers/smtp";
import { startFakeTwilio, TWILIO_SID, TWILIO_TOKEN } from "./helpers/twilio";
import { saveProvider } from "@/lib/providers";
import { getContact, setTags } from "@/lib/contacts/service";
import { setChannelConsent, setPhone } from "@/lib/channels/consent";
import { saveTextSettings, setQuietZone } from "@/lib/channels/settings";
import { contactFlows, createFlow, flowCounts, getFlow, listFlows, setFlowStatus, updateFlow, type StepInput } from "@/lib/flows/service";
import { nextClock } from "@/lib/flows/clock";
import { advanceFlows } from "@/lib/flows/engine";
import { allSteps, type Step, type Trigger } from "@/lib/flows/types";
import { stopBoss } from "@/lib/queue";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const GO: Trigger = { type: "tag_added", tag: "go" };
const EVERY = [1, 2, 3, 4, 5, 6, 7];
const tag = (name: string): StepInput => ({ type: "change", what: "tag_add", name });
const runOf = async (contactId: string) => (await db.select().from(flowRuns).where(eq(flowRuns.contactId, contactId)))[0];
const tagsOf = async (contactId: string) => (await getContact(contactId))!.tags;

describe("flows that keep steady", () => {
  let smtp: Awaited<ReturnType<typeof startFakeSmtp>>;
  beforeEach(async () => {
    await resetDb();
    smtp = await startFakeSmtp();
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Tea Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    await smtp.stop();
  });
  afterAll(stopBoss);

  async function live(trigger: Trigger, steps: StepInput[]) {
    const f = await createFlow({ name: "Flow", trigger });
    await updateFlow(f.id, { steps });
    expect(await setFlowStatus(f.id, "live")).toEqual({ ok: true });
    return (await getFlow(f.id))!;
  }
  const start = async (email: string) => {
    const c = await makeContact({ email });
    await setTags(c.id, ["go"]);
    return c;
  };

  describe("a step that goes wrong", () => {
    /** A live flow whose second step cannot work: its email has no real id. */
    async function broken() {
      const f = await live(GO, [tag("first"), tag("second")]);
      await db.update(flows).set({ steps: [f.steps[0], { id: f.steps[1].id, type: "email", campaignId: "gone" }] }).where(eq(flows.id, f.id));
      vi.spyOn(console, "error").mockImplementation(() => {});
      return f;
    }

    it("is tried five times, further and further apart, and then the person leaves with a reason", async () => {
      await broken();
      const c = await start("a@example.com");
      let now = new Date(Date.now() + 1000);
      const waits: number[] = [];
      for (let i = 1; i <= 4; i++) {
        expect(await advanceFlows(now)).toBe(1);
        const run = await runOf(c.id);
        expect(run).toMatchObject({ status: "waiting", tries: i });
        waits.push((run.heldUntil!.getTime() - now.getTime()) / MINUTE);
        // Not a moment before.
        expect(await advanceFlows(new Date(run.heldUntil!.getTime() - 1000))).toBe(0);
        now = new Date(run.heldUntil!.getTime() + 1000);
      }
      expect(waits).toEqual([10, 60, 360, 1440]);
      expect(await advanceFlows(now)).toBe(1);
      expect(await runOf(c.id)).toMatchObject({ status: "left", waitingAt: null, heldUntil: null });
      expect((await contactFlows(c.id))[0]).toMatchObject({ status: "left", reason: "Something went wrong five times in a row." });
      expect(await advanceFlows(new Date(now.getTime() + 30 * DAY))).toBe(0);
    });

    it("counts from the start again once a step works", async () => {
      const f = await live(GO, [tag("first"), { type: "wait", amount: 1, unit: "days" }, tag("second")]);
      const c = await start("b@example.com");
      await db.update(flowRuns).set({ tries: 4 });
      await advanceFlows();
      expect(await runOf(c.id)).toMatchObject({ status: "waiting", waitingAt: f.steps[1].id, tries: 0 });
    });

    it("does not hold up the others", async () => {
      await broken();
      const ok = await live({ type: "tag_added", tag: "fine" }, [tag("done")]);
      const a = await start("a@example.com");
      const b = await makeContact({ email: "b@example.com" });
      await setTags(b.id, ["fine"]);
      await advanceFlows();
      expect(await runOf(a.id)).toMatchObject({ status: "waiting", tries: 1 });
      expect(await runOf(b.id)).toMatchObject({ flowId: ok.id, status: "done", tries: 0 });
    });

    it("someone who came in for another reason than the flow now has goes on", async () => {
      const id = (await makeContact({ email: "c@example.com" })).id;
      const starts: [Trigger, string][] = [
        [{ type: "order_shipped" }, "browse:2026-12-27"],
        [{ type: "order_placed" }, "date:2026"],
        [{ type: "replenish", daysBefore: 3 }, "date:2026"],
        [{ type: "wishlist", days: 3 }, "browse:2026-12-27"],
        [{ type: "back_in_stock" }, "date:2026"],
      ];
      for (const [trigger, entryKey] of starts) {
        const f = await live(trigger, [{ type: "push", title: "Hi", text: "News", url: "https://shop.test/" }]);
        await db.insert(flowRuns).values({ flowId: f.id, contactId: id, entryKey });
      }
      await advanceFlows(new Date("2099-12-07T12:00:00Z"));
      expect((await db.select().from(flowRuns)).map((r) => [r.status, r.reason, r.tries])).toEqual(starts.map(() => ["done", null, 0]));
    });
  });

  describe("pausing while people are under way", () => {
    let twilio: Awaited<ReturnType<typeof startFakeTwilio>>;
    beforeEach(async () => {
      twilio = await startFakeTwilio();
      process.env.TWILIO_API_BASE = twilio.url;
      expect(await saveTextSettings({ accountSid: TWILIO_SID, authToken: TWILIO_TOKEN, smsFrom: "+15005550006", whatsappFrom: "+15005550009" })).toEqual({ ok: true });
    });
    afterEach(async () => {
      delete process.env.TWILIO_API_BASE;
      await twilio.stop();
    });
    const NOON = new Date("2099-12-07T12:00:00Z");
    const startAll = async () => {
      const people = [];
      for (const n of [1, 2, 3]) {
        const c = await makeContact({ email: `p${n}@example.com` });
        await setPhone(c.id, `+35386111111${n}`);
        await setChannelConsent(c.id, "sms", true);
        await setTags(c.id, ["go"]);
        people.push(c);
      }
      return people;
    };
    /** The owner does something while the first text is on its way. */
    const duringFirstText = (what: () => Promise<unknown>) => {
      const real = globalThis.fetch;
      let first = true;
      vi.spyOn(globalThis, "fetch").mockImplementation(async (...args) => {
        const r = await real(...args);
        if (first && String(args[0]).startsWith(twilio.url)) {
          first = false;
          await what();
        }
        return r;
      });
    };

    it("stops the round at once: nobody gets the next step, and nothing is lost or done twice afterwards", async () => {
      const f = await live(GO, [{ type: "sms", text: "One" }, { type: "sms", text: "Two" }]);
      const people = await startAll();
      duringFirstText(() => setFlowStatus(f.id, "paused"));
      await advanceFlows(NOON);
      expect(twilio.state.messages.map((m) => m.Body)).toEqual(["One"]);
      const runs = await db.select().from(flowRuns);
      expect(runs.map((r) => [r.status, r.heldUntil, r.tries])).toEqual(people.map(() => ["waiting", null, 0]));
      // Who got the text stands behind it, the others are where they were.
      expect(runs.map((r) => [r.step, r.stepId]).sort()).toEqual([[0, null], [0, null], [1, f.steps[1].id]]);
      expect(await setFlowStatus(f.id, "live")).toEqual({ ok: true });
      await advanceFlows(NOON);
      expect(twilio.state.messages.map((m) => `${m.To} ${m.Body}`).sort()).toEqual([1, 2, 3].flatMap((n) => [`+35386111111${n} One`, `+35386111111${n} Two`]));
      expect(await db.select().from(messages)).toHaveLength(6);
      expect((await db.select().from(flowRuns)).every((r) => r.status === "done")).toBe(true);
    });

    it("changed steps count from the next person on, also within the round", async () => {
      const f = await live(GO, [{ type: "sms", text: "Wrong" }]);
      await startAll();
      duringFirstText(async () => {
        await setFlowStatus(f.id, "paused");
        await updateFlow(f.id, { steps: [{ id: f.steps[0].id, type: "sms", text: "Right" }] });
        await setFlowStatus(f.id, "live");
      });
      await advanceFlows(NOON);
      expect(twilio.state.messages.map((m) => m.Body)).toEqual(["Wrong", "Right", "Right"]);
    });

    it("someone whose wait just ended keeps the answer over the pause", async () => {
      const f = await live(GO, [{ type: "until", event: "click", amount: 2, unit: "days" }, { type: "sms", text: "After" }]);
      await startAll();
      await advanceFlows();
      await db.update(flowRuns).set({ waitingFor: "!", nextAt: new Date() });
      duringFirstText(() => setFlowStatus(f.id, "paused"));
      await advanceFlows(NOON);
      expect(twilio.state.messages).toHaveLength(1);
      const held = (await db.select().from(flowRuns)).filter((r) => r.waitingAt);
      expect(held.map((r) => [r.status, r.stepId, r.waitingAt, r.waitingFor, r.heldUntil])).toEqual([1, 2].map(() => ["waiting", f.steps[0].id, f.steps[0].id, "!", null]));
      await setFlowStatus(f.id, "live");
      await advanceFlows(NOON);
      expect(twilio.state.messages).toHaveLength(3);
      expect((await db.select().from(flowPasses).where(eq(flowPasses.stepId, f.steps[0].id))).map((p) => p.outcome)).toEqual(["yes", "yes", "yes"]);
    });
  });

  describe("turning a paused flow on again", () => {
    // A Friday.
    const FRIDAY = Date.parse("2026-12-11T00:00:00Z");
    const at = (ms: number) => new Date(FRIDAY + ms);
    /** Only the clock stands still: timers, sockets and the database go on. */
    const clock = (now: Date) => vi.useFakeTimers({ now, toFake: ["Date"] });
    const nine = (days = EVERY): StepInput => ({ type: "clock", at: "09:00", days });
    /** Someone who waits at a step of a flow that is paused, until `nextAt`. */
    async function waitingAt(f: { id: string; steps: { id: string }[] }, n: number, nextAt: Date) {
      const c = await makeContact();
      await db.insert(flowRuns).values({ flowId: f.id, contactId: c.id, step: n + 1, stepId: f.steps[n + 1].id, waitingAt: f.steps[n].id, nextAt, enteredAt: new Date(nextAt.getTime() - HOUR) });
      return c;
    }
    async function pausedFor(trigger: Trigger, steps: StepInput[], n: number, nextAt: Date, back: Date) {
      await setQuietZone("UTC");
      const f = await live(trigger, steps);
      await setFlowStatus(f.id, "paused");
      const c = await waitingAt(f, n, nextAt);
      clock(back);
      expect(await setFlowStatus(f.id, "live")).toEqual({ ok: true });
      await advanceFlows(back);
      return { f, c, run: await runOf(c.id) };
    }

    it("whose time of day passed meanwhile waits for the next such time, and gets the step once then", async () => {
      // Monday to Friday at nine; on again on Sunday night at eleven.
      const { f, c, run } = await pausedFor(GO, [nine([1, 2, 3, 4, 5]), tag("on")], 0, at(9 * HOUR), at(2 * DAY + 23 * HOUR));
      expect(run).toMatchObject({ status: "waiting", step: 1, stepId: f.steps[1].id, waitingAt: f.steps[0].id, nextAt: at(3 * DAY + 9 * HOUR) });
      expect(await tagsOf(c.id)).toEqual([]);
      await advanceFlows(at(3 * DAY + 9 * HOUR + MINUTE));
      expect(await tagsOf(c.id)).toEqual(["on"]);
      expect(await runOf(c.id)).toMatchObject({ status: "done" });
    });

    it("whose time of day passed a few minutes ago goes on at once", async () => {
      const { c } = await pausedFor(GO, [nine(), tag("on")], 0, at(9 * HOUR), at(9 * HOUR + 14 * MINUTE));
      expect(await tagsOf(c.id)).toEqual(["on"]);
    });

    it("goes on at once from any other wait, however long ago it ended", async () => {
      const { c } = await pausedFor(GO, [{ type: "wait", amount: 1, unit: "days" }, tag("on")], 0, at(9 * HOUR), at(2 * DAY + 23 * HOUR));
      expect(await tagsOf(c.id)).toEqual(["on"]);
    });

    it("leaves a time that is still ahead alone", async () => {
      const { run } = await pausedFor(GO, [nine([1]), tag("on")], 0, at(3 * DAY + 9 * HOUR), at(DAY));
      expect(run.nextAt).toEqual(at(3 * DAY + 9 * HOUR));
    });

    it("goes by the time the step says now", async () => {
      await setQuietZone("UTC");
      const f = await live(GO, [nine(), tag("on")]);
      await setFlowStatus(f.id, "paused");
      const c = await waitingAt(f, 0, at(9 * HOUR));
      await updateFlow(f.id, { steps: [{ ...nine(), id: f.steps[0].id, at: "18:00" } as StepInput, { ...tag("on"), id: f.steps[1].id }] });
      clock(at(10 * HOUR));
      await setFlowStatus(f.id, "live");
      expect((await runOf(c.id)).nextAt).toEqual(at(18 * HOUR));
    });

    const BIRTHDAY: Trigger = { type: "date", field: "birthday", daysBefore: 0 };
    it("a birthday email still goes out on the day, and otherwise the next morning", async () => {
      const same = await pausedFor(BIRTHDAY, [nine(), tag("on")], 0, at(9 * HOUR), at(14 * HOUR));
      expect(await tagsOf(same.c.id)).toEqual(["on"]);
      vi.useRealTimers();
      const late = await pausedFor(BIRTHDAY, [nine(), tag("on")], 0, at(9 * HOUR), at(DAY + 23 * HOUR));
      expect(late.run.nextAt).toEqual(at(2 * DAY + 9 * HOUR));
      expect(await tagsOf(late.c.id)).toEqual([]);
      // Only the first step belongs to the day itself.
      vi.useRealTimers();
      const second = await pausedFor(BIRTHDAY, [{ type: "wait", amount: 1, unit: "hours" }, nine(), tag("on")], 1, at(9 * HOUR), at(14 * HOUR));
      expect(second.run.nextAt).toEqual(at(DAY + 9 * HOUR));
    });

    it("the day of a birthday is the one in the workspace's time zone", async () => {
      const f = await live(BIRTHDAY, [{ type: "clock", at: "00:30", days: EVERY }, tag("on")]);
      await setQuietZone("Europe/Belgrade");
      await setFlowStatus(f.id, "paused");
      // Half past midnight on Friday in Belgrade is still Thursday in UTC.
      const c = await waitingAt(f, 0, at(-30 * MINUTE));
      clock(at(14 * HOUR));
      await setFlowStatus(f.id, "live");
      await advanceFlows(at(14 * HOUR));
      expect(await tagsOf(c.id)).toEqual(["on"]);
    });

    describe("with emails that were already queued", () => {
      const letter: StepInput = { type: "email" };
      const emailsOf = (f: { steps: Step[] }) => allSteps(f.steps).flatMap((s) => (s.type === "email" ? [s.campaignId] : []));
      /** One person's email for each letter of the flow, queued at `queued`; paused; on again at `back`. When each may go now. */
      async function queuedFor(trigger: Trigger, steps: StepInput[], queued: Date, back: Date, status: "queued" | "sent" = "queued") {
        await setQuietZone("UTC");
        const f = await updateFlow((await createFlow({ name: "Letters", trigger })).id, { steps });
        await db.update(campaigns).set({ subject: "Hello" }).where(eq(campaigns.flowId, f.id));
        expect(await setFlowStatus(f.id, "live")).toEqual({ ok: true });
        await setFlowStatus(f.id, "paused");
        const c = await makeContact();
        for (const id of emailsOf(f)) await db.insert(sends).values({ campaignId: id, contactId: c.id, email: c.email, status, createdAt: queued });
        clock(back);
        expect(await setFlowStatus(f.id, "live")).toEqual({ ok: true });
        const rows = await db.select().from(sends);
        return emailsOf(f).map((id) => rows.find((r) => r.campaignId === id)!.nextAttemptAt);
      }
      const NIGHT = at(2 * DAY + 23 * HOUR);
      const MONDAY = at(3 * DAY + 9 * HOUR);
      const WEEKDAYS = [1, 2, 3, 4, 5];

      it("they wait for the next such time too, also behind a branch or another step", async () => {
        const steps: StepInput[] = [nine(WEEKDAYS), tag("on"), letter, { type: "split", filter: { version: 1, match: "all", conditions: [] }, percent: 50, yes: [letter], no: [letter] } as unknown as StepInput, letter];
        expect(await queuedFor(GO, steps, at(9 * HOUR + MINUTE), NIGHT)).toEqual([MONDAY, MONDAY, MONDAY, MONDAY]);
      });

      it("others go on at once: after another wait, before the time of day, and just now", async () => {
        expect(await queuedFor(GO, [letter, nine(WEEKDAYS), { type: "wait", amount: 1, unit: "hours" }, letter], at(9 * HOUR + MINUTE), NIGHT)).toEqual([null, null]);
        vi.useRealTimers();
        await resetDb();
        await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Tea Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
        expect(await queuedFor(GO, [nine(WEEKDAYS), letter], at(9 * HOUR + MINUTE), at(9 * HOUR + 10 * MINUTE))).toEqual([null]);
      });

      it("a birthday email still goes out on the day", async () => {
        const birthday: Trigger = { type: "date", field: "birthday", daysBefore: 0 };
        expect(await queuedFor(birthday, [nine(), letter], at(9 * HOUR + MINUTE), at(14 * HOUR))).toEqual([null]);
      });

      it("a second pause, in the middle of the time they were moved to, does not move them again", async () => {
        const steps: StepInput[] = [nine(WEEKDAYS), letter];
        expect(await queuedFor(GO, steps, at(9 * HOUR + MINUTE), NIGHT)).toEqual([MONDAY]);
        const [f] = await listFlows();
        await setFlowStatus(f.id, "paused");
        clock(new Date(MONDAY.getTime() + 5 * MINUTE));
        expect(await setFlowStatus(f.id, "live")).toEqual({ ok: true });
        expect((await db.select().from(sends))[0].nextAttemptAt).toEqual(MONDAY);
        // Missed again, by hours: then it is the day after.
        await setFlowStatus(f.id, "paused");
        clock(new Date(MONDAY.getTime() + 5 * HOUR));
        expect(await setFlowStatus(f.id, "live")).toEqual({ ok: true });
        expect((await db.select().from(sends))[0].nextAttemptAt).toEqual(new Date(MONDAY.getTime() + DAY));
      });

      it("what is already sent stays as it was", async () => {
        expect(await queuedFor(GO, [nine(WEEKDAYS), letter], at(9 * HOUR + MINUTE), NIGHT, "sent")).toEqual([null]);
      });
    });

    it("a worker that is behind while the flow stays on sends to everyone the same day", async () => {
      await setQuietZone("UTC");
      const f = await live(GO, [nine(), tag("on")]);
      const c = await waitingAt(f, 0, at(9 * HOUR));
      clock(at(9 * HOUR + 40 * MINUTE));
      // Pressing the button twice is not a pause.
      await setFlowStatus(f.id, "live");
      await advanceFlows(at(9 * HOUR + 40 * MINUTE));
      expect(await tagsOf(c.id)).toEqual(["on"]);
      expect(nextClock(at(9 * HOUR + 40 * MINUTE), "UTC", "09:00", EVERY)).toEqual(at(DAY + 9 * HOUR));
    });
  });

  it("counts people the same in the list and for one flow", async () => {
    const a = await live(GO, [tag("x")]);
    const b = await live(GO, [tag("y")]);
    await db.execute(sql`insert into contacts (email, status) select 'n' || g || '@example.com', 'subscribed' from generate_series(1, 9) g`);
    const states = [["waiting", false], ["waiting", false], ["done", false], ["done", false], ["done", false], ["left", false], ["left", true], ["left", true], ["skipped", false]] as const;
    const people = (await db.execute<{ id: string }>(sql`select id from contacts order by email`)).rows;
    for (const [i, [status, heldOut]] of states.entries()) await db.insert(flowRuns).values({ flowId: a.id, contactId: people[i].id, status, heldOut });
    const want = { entered: 6, held: 2, waiting: 2, done: 3, left: 1 };
    const none = { entered: 0, held: 0, waiting: 0, done: 0, left: 0 };
    const rows = await listFlows();
    expect(rows.find((r) => r.id === a.id)).toMatchObject(want);
    expect(rows.find((r) => r.id === b.id)).toMatchObject(none);
    expect(await flowCounts(a.id)).toEqual(want);
    expect(await flowCounts(b.id)).toEqual(none);
    expect(await flowCounts("nope")).toEqual(none);
  });
});
