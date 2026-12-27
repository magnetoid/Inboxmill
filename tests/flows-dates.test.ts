// Date flows: the day is the one in the workspace's time zone, 29 February is not skipped, and the ready-made birthday flow waits for the morning.
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { contacts, flowRuns, sends } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { startFakeSmtp } from "./helpers/smtp";
import { saveProvider } from "@/lib/providers";
import { setQuietZone } from "@/lib/channels/settings";
import { createFlow, getFlow, setFlowStatus, updateFlow, type StepInput } from "@/lib/flows/service";
import { advanceFlows, enterTimedFlows } from "@/lib/flows/engine";
import { makeReadyFlow } from "@/lib/flows/library";
import type { Trigger } from "@/lib/flows/types";
import { stopBoss } from "@/lib/queue";

const entries = async () => (await db.select().from(flowRuns)).map((r) => [r.contactId, r.entryKey]).sort();

describe("date flows", () => {
  beforeEach(async () => {
    await resetDb();
    const smtp = await startFakeSmtp();
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Tea Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
    await smtp.stop();
  });
  afterAll(stopBoss);

  async function live(trigger: Trigger) {
    const f = await createFlow({ name: "Flow", trigger });
    await updateFlow(f.id, { steps: [{ type: "wait", amount: 1, unit: "minutes" }] });
    expect(await setFlowStatus(f.id, "live")).toEqual({ ok: true });
    return (await getFlow(f.id))!;
  }
  const born = (email: string, birthday: string) => makeContact({ email, fields: { birthday } });

  it("the day is the one in the workspace's time zone, east of UTC", async () => {
    await setQuietZone("Europe/Belgrade");
    await live({ type: "date", field: "birthday", daysBefore: 0 });
    const today = await born("today@example.com", "1990-12-11");
    await born("yesterday@example.com", "1990-12-10");
    // Ten past midnight on 11 December in Belgrade.
    await enterTimedFlows(new Date("2026-12-10T23:10:00Z"));
    expect(await entries()).toEqual([[today.id, "date:2026"]]);
  });

  it("the day is the one in the workspace's time zone, west of UTC", async () => {
    await setQuietZone("America/New_York");
    await live({ type: "date", field: "birthday", daysBefore: 0 });
    await born("tomorrow@example.com", "1990-12-11");
    const today = await born("today@example.com", "12-10");
    // Nine in the evening on 10 December in New York.
    await enterTimedFlows(new Date("2026-12-11T02:00:00Z"));
    expect(await entries()).toEqual([[today.id, "date:2026"]]);
  });

  it("the year of the occasion is the one in that zone too", async () => {
    await setQuietZone("Europe/Belgrade");
    await live({ type: "date", field: "birthday", daysBefore: 0 });
    const c = await born("newyear@example.com", "1990-01-01");
    await enterTimedFlows(new Date("2026-12-31T23:10:00Z"));
    expect(await entries()).toEqual([[c.id, "date:2027"]]);
  });

  it("29 February comes on 28 February in a year without one, and on its own day in a leap year", async () => {
    await live({ type: "date", field: "birthday", daysBefore: 0 });
    const leap = await born("leap@example.com", "1992-02-29");
    const short = await born("short@example.com", "02-29");
    const plain = await born("plain@example.com", "1990-02-28");
    await enterTimedFlows(new Date("2027-02-28T10:00:00Z"));
    expect(await entries()).toEqual([[leap.id, "date:2027"], [short.id, "date:2027"], [plain.id, "date:2027"]].sort());
    await db.delete(flowRuns);
    await enterTimedFlows(new Date("2028-02-28T10:00:00Z"));
    expect(await entries()).toEqual([[plain.id, "date:2028"]]);
    await db.delete(flowRuns);
    await enterTimedFlows(new Date("2028-02-29T10:00:00Z"));
    expect(await entries()).toEqual([[leap.id, "date:2028"], [short.id, "date:2028"]].sort());
  });

  it("29 February counts the days before from 28 February in a year without one", async () => {
    await live({ type: "date", field: "birthday", daysBefore: 2 });
    const leap = await born("leap@example.com", "1992-02-29");
    await enterTimedFlows(new Date("2027-02-25T10:00:00Z"));
    expect(await entries()).toEqual([]);
    await enterTimedFlows(new Date("2027-02-26T10:00:00Z"));
    expect(await entries()).toEqual([[leap.id, "date:2027"]]);
  });

  it("the anniversary of signing up is counted in the zone", async () => {
    await setQuietZone("Europe/Belgrade");
    await live({ type: "date", field: "created_at", daysBefore: 0 });
    const c = await makeContact({ email: "late@example.com" });
    // Half past midnight on 10 December 2025 in Belgrade.
    await db.update(contacts).set({ createdAt: new Date("2025-12-09T23:30:00Z") }).where(eq(contacts.id, c.id));
    await enterTimedFlows(new Date("2026-12-09T10:00:00Z"));
    expect(await entries()).toEqual([]);
    await enterTimedFlows(new Date("2026-12-09T23:10:00Z"));
    expect(await entries()).toEqual([[c.id, "date:2026"]]);
  });

  it("nobody comes in twice for one date when the time zone changes", async () => {
    await live({ type: "date", field: "created_at", daysBefore: 0 });
    const c = await makeContact({ email: "edge@example.com" });
    // 31 December 2025 in UTC, 1 January 2026 in Belgrade.
    await db.update(contacts).set({ createdAt: new Date("2025-12-31T23:30:00Z") }).where(eq(contacts.id, c.id));
    const first = new Date("2026-12-31T00:03:00Z");
    await enterTimedFlows(first);
    expect(await entries()).toEqual([[c.id, "date:2026"]]);
    await db.update(flowRuns).set({ enteredAt: first, status: "done" });
    await setQuietZone("Europe/Belgrade");
    // The same evening it is 1 January 2027 there: another year in the key, the same anniversary.
    await enterTimedFlows(new Date("2026-12-31T23:03:00Z"));
    expect(await entries()).toEqual([[c.id, "date:2026"]]);
    await enterTimedFlows(new Date("2027-12-31T23:03:00Z"));
    expect(await entries()).toEqual([[c.id, "date:2026"], [c.id, "date:2028"]]);
  });

  it("nobody comes in twice when the zone moves back into the old year", async () => {
    await live({ type: "date", field: "created_at", daysBefore: 0 });
    const c = await makeContact({ email: "edge@example.com" });
    // 1 January 2026 in UTC, 31 December 2025 in New York.
    await db.update(contacts).set({ createdAt: new Date("2026-01-01T00:01:00Z") }).where(eq(contacts.id, c.id));
    const first = new Date("2027-01-01T00:03:00Z");
    await enterTimedFlows(first);
    await db.update(flowRuns).set({ enteredAt: first, status: "done" });
    await setQuietZone("America/New_York");
    await enterTimedFlows(new Date("2027-01-01T00:18:00Z"));
    expect(await entries()).toEqual([[c.id, "date:2027"]]);
  });

  it("knows the time zone however it is written", async () => {
    expect(await setQuietZone("europe/belgrade")).toEqual({ ok: true });
    await live({ type: "date", field: "birthday", daysBefore: 0 });
    const c = await born("today@example.com", "1990-12-11");
    await enterTimedFlows(new Date("2026-12-10T23:10:00Z"));
    expect(await entries()).toEqual([[c.id, "date:2026"]]);
  });

  it("nobody gets a second birthday in one year when the time zone changes", async () => {
    await live({ type: "date", field: "birthday", daysBefore: 0 });
    const c = await born("once@example.com", "1990-01-01");
    for (const [zone, at] of [["UTC", "2027-01-01T00:03:00Z"], ["America/New_York", "2027-01-01T05:03:00Z"], ["Pacific/Auckland", "2027-01-01T06:03:00Z"]]) {
      await setQuietZone(zone);
      await enterTimedFlows(new Date(at));
      await db.update(flowRuns).set({ enteredAt: new Date(at), status: "done" });
    }
    expect(await entries()).toEqual([[c.id, "date:2027"]]);
  });

  it("goes by UTC when the database does not know the time zone by name", async () => {
    // Postgres would read this one the other way round, as five hours behind.
    expect(await setQuietZone("+05:00")).toEqual({ ok: true });
    await live({ type: "date", field: "birthday", daysBefore: 0 });
    const c = await born("today@example.com", "1990-12-11");
    await enterTimedFlows(new Date("2026-12-11T02:00:00Z"));
    expect(await entries()).toEqual([[c.id, "date:2026"]]);
  });

  it("the ready-made birthday flow waits for nine in the morning before it writes", async () => {
    await setQuietZone("Europe/Belgrade");
    const f = await makeReadyFlow("birthday");
    expect(f.steps.map((s) => s.type)).toEqual(["clock", "email"]);
    expect(f.steps[0]).toMatchObject({ at: "09:00", days: [1, 2, 3, 4, 5, 6, 7] });
    expect(await setFlowStatus(f.id, "live")).toEqual({ ok: true });
    const c = await born("b@example.com", "1990-12-11");
    const night = new Date("2026-12-10T23:03:00Z");
    await enterTimedFlows(night);
    // The database marks them as due by its own clock, not by this night.
    await db.update(flowRuns).set({ nextAt: night });
    expect(await advanceFlows(night)).toBe(1);
    const [run] = await db.select().from(flowRuns);
    expect(run).toMatchObject({ contactId: c.id, status: "waiting", nextAt: new Date("2026-12-11T08:00:00Z") });
  });

  it("someone who comes in after nine gets the birthday email the same day", async () => {
    await setQuietZone("Europe/Belgrade");
    const f = await makeReadyFlow("birthday");
    expect(await setFlowStatus(f.id, "live")).toEqual({ ok: true });
    const c = await born("b@example.com", "1990-12-11");
    // Two in the afternoon in Belgrade.
    const day = new Date("2026-12-11T13:00:00Z");
    await enterTimedFlows(day);
    await db.update(flowRuns).set({ nextAt: day });
    await advanceFlows(day);
    expect((await db.select().from(flowRuns))[0]).toMatchObject({ contactId: c.id, status: "done", step: 2 });
    expect((await db.select().from(sends)).map((s) => s.contactId)).toEqual([c.id]);
    await enterTimedFlows(new Date("2026-12-11T13:15:00Z"));
    expect(await db.select().from(flowRuns)).toHaveLength(1);
  });

  it("only a first step on a chosen day goes on at once: any other clock step waits for its next time", async () => {
    const all = [1, 2, 3, 4, 5, 6, 7];
    // A Friday, two in the afternoon in UTC.
    const day = new Date("2026-12-11T14:00:00Z");
    const next = async (trigger: Trigger, steps: StepInput[]) => {
      const f = await createFlow({ name: "Flow", trigger });
      const made = await updateFlow(f.id, { steps });
      expect(await setFlowStatus(f.id, "live")).toEqual({ ok: true });
      const [run] = await db.insert(flowRuns).values({ flowId: f.id, contactId: c.id, nextAt: day }).returning();
      await advanceFlows(day);
      const [now] = await db.select().from(flowRuns).where(eq(flowRuns.id, run.id));
      return [made.steps.findIndex((s) => s.id === now.waitingAt), now.nextAt.toISOString()];
    };
    const c = await born("b@example.com", "1990-12-11");
    const date: Trigger = { type: "date", field: "birthday", daysBefore: 0 };
    const nine: StepInput = { type: "clock", at: "09:00", days: all };
    expect(await next(date, [nine, nine])).toEqual([1, "2026-12-12T09:00:00.000Z"]);
    expect(await next(date, [{ type: "clock", at: "09:00", days: [1] }])).toEqual([0, "2026-12-14T09:00:00.000Z"]);
    expect(await next(date, [{ type: "clock", at: "18:00", days: all }])).toEqual([0, "2026-12-11T18:00:00.000Z"]);
    expect(await next({ type: "subscribed" }, [nine])).toEqual([0, "2026-12-12T09:00:00.000Z"]);
  });

  it("the ready-made goodbye flow writes in the morning too", async () => {
    const f = await makeReadyFlow("goodbye");
    expect(f.steps.map((s) => s.type)).toEqual(["clock", "check", "email"]);
    expect(f.steps[0]).toMatchObject({ at: "09:00", days: [1, 2, 3, 4, 5, 6, 7] });
  });
});
