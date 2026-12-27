// The lists and charts that had to get faster on a big account: the same numbers as before, with far less reading.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, contacts, events, flows, savedFilters, segmentSizes, sends, suppressions } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { createCampaign, listCampaignPage, updateCampaign } from "@/lib/campaigns/service";
import * as campaignEvents from "@/lib/campaigns/events";
import { pruneAutoOpens } from "@/lib/campaigns/events";
import { recoverStuckSends } from "@/lib/campaigns/send";
import { campaignStats, listStats, overviewStats } from "@/lib/campaigns/stats";
import { parseFilter } from "@/lib/contacts/filter";
import * as growth from "@/lib/contacts/growth";
import { createImport, runImport } from "@/lib/contacts/import";
import { listSavedFilters, upsertSavedFilter } from "@/lib/contacts/saved-filters";
import { setTags } from "@/lib/contacts/service";
import * as flowEngine from "@/lib/flows/engine";
import { audienceChange } from "@/lib/home";
import { minuteRound } from "@/worker/run";

const DAY = 86_400_000;
/** Midnight UTC, `back` days before today, moved by `ms`. */
const midnight = (back: number, ms = 0) => new Date(new Date().setUTCHours(0, 0, 0, 0) - back * DAY + ms);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const dayList = (n: number) => Array.from({ length: n }, (_, i) => iso(midnight(n - 1 - i)));

type Node = { "Relation Name"?: string; "Actual Loops": number; Plans?: Node[] };
const looks = (n: Node, table: string): number => (n["Relation Name"] === table ? n["Actual Loops"] : 0) + (n.Plans ?? []).reduce((a, p) => a + looks(p, table), 0);
/** How many times the queries of `work` go through a table, as Postgres itself counts it. */
async function timesRead(table: string, work: () => Promise<unknown>): Promise<number> {
  const spy = vi.spyOn(db, "execute");
  await work();
  const asked = spy.mock.calls.map((c) => c[0] as SQL);
  spy.mockRestore();
  expect(asked.length, "queries that went through db.execute").toBeGreaterThan(0);
  let n = 0;
  for (const q of asked) {
    const r = await db.execute<{ "QUERY PLAN": { Plan: Node }[] }>(sql`explain (analyze, format json) ${q}`);
    n += looks(r.rows[0]["QUERY PLAN"][0].Plan, table);
  }
  return n;
}

beforeEach(resetDb);
afterEach(() => void vi.restoreAllMocks());

describe("the daily email chart", () => {
  type Row = Partial<typeof sends.$inferInsert>;
  const put = async (rows: Row[]) => {
    const c = await createCampaign("Chart");
    await db.insert(sends).values(rows.map((r, i) => ({ campaignId: c.id, email: `p${i}@example.com`, status: "sent" as const, ...r })));
  };

  it("puts each email on its UTC day, up to the last millisecond before midnight", async () => {
    const rows: Row[] = [
      { sentAt: midnight(6, -1) }, // the last moment before a period of 7 days
      { sentAt: midnight(6), firstOpenedAt: midnight(6), firstClickedAt: midnight(5, -1) },
      { sentAt: midnight(5, -1), firstOpenedAt: midnight(5) },
      { sentAt: midnight(5), status: "bounced" },
      { sentAt: midnight(3, 5000), status: "complained", firstOpenedAt: midnight(0) },
      { sentAt: midnight(20), firstOpenedAt: midnight(1), firstClickedAt: midnight(1) }, // sent before, read within
      { sentAt: midnight(0) },
      { sentAt: midnight(-1) }, // tomorrow
      { sentAt: midnight(2), status: "failed" },
      { status: "queued" },
      { sentAt: midnight(2), phone: "+38160000000", firstOpenedAt: midnight(2), firstClickedAt: midnight(2) }, // a text
    ];
    await put(rows);
    for (const n of [1, 2, 7, 30]) {
      const mail = rows.filter((r) => !r.phone);
      const on = (k: "sentAt" | "firstOpenedAt" | "firstClickedAt", day: string, of: string[]) => mail.filter((r) => r[k] && iso(r[k]!) === day && of.includes(r.status ?? "sent")).length;
      const any = ["sent", "bounced", "complained", "failed", "queued"];
      const byDay = dayList(n).map((day) => ({ day, sent: on("sentAt", day, ["sent", "bounced", "complained"]), opened: on("firstOpenedAt", day, any), clicked: on("firstClickedAt", day, any) }));
      const sum = (k: "sent" | "opened" | "clicked") => byDay.reduce((a, d) => a + d[k], 0);
      const delivered = dayList(n).reduce((a, day) => a + on("sentAt", day, ["sent", "complained"]), 0);
      expect(await overviewStats(n)).toEqual({ sent: sum("sent"), delivered, opened: sum("opened"), clicked: sum("clicked"), byDay });
    }
    expect((await overviewStats(7)).byDay.map((d) => [d.sent, d.opened, d.clicked])).toEqual([[2, 1, 1], [1, 1, 0], [0, 0, 0], [1, 0, 0], [0, 0, 0], [0, 1, 1], [1, 1, 0]]);
  });

  it("is all zeros when nothing was sent", async () => {
    expect(await overviewStats(3)).toEqual({ sent: 0, delivered: 0, opened: 0, clicked: 0, byDay: dayList(3).map((day) => ({ day, sent: 0, opened: 0, clicked: 0 })) });
  });

  it("goes through the emails as often for 90 days as for one", async () => {
    await put([{ sentAt: midnight(0) }]);
    expect(await timesRead("sends", () => overviewStats(90))).toBeLessThanOrEqual(3);
  });
});

describe("the subscriber chart", () => {
  it("puts who joined and left on their UTC day, up to the last millisecond before midnight", async () => {
    const joined = [midnight(4, -1), midnight(4), midnight(3, -1), midnight(1), midnight(0)];
    for (const createdAt of joined) await db.update(contacts).set({ createdAt }).where(eq(contacts.id, (await makeContact()).id));
    await db.update(contacts).set({ createdAt: midnight(2), status: "pending" }).where(eq(contacts.id, (await makeContact()).id));
    await db.insert(suppressions).values([midnight(4, -1), midnight(3, -1), midnight(3), midnight(0)].map((createdAt, i) => ({ email: `gone${i}@example.com`, reason: "unsubscribed" as const, createdAt })));
    // Worked back from 5 today. Joined: 2, 0, 0, 1, 1. Left: 1, 1, 0, 0, 1.
    expect(await audienceChange(5)).toEqual({ subscribed: 5, joined: 4, left: 3, daily: [5, 4, 4, 5, 5] });
    expect(await audienceChange(1)).toEqual({ subscribed: 5, joined: 1, left: 1, daily: [5] });
  });

  it("goes through the contacts and the people who left as often for 90 days as for one", async () => {
    await makeContact();
    await db.insert(suppressions).values({ email: "gone@example.com", reason: "unsubscribed" });
    expect(await timesRead("contacts", () => audienceChange(90))).toBeLessThanOrEqual(2);
    expect(await timesRead("suppressions", () => audienceChange(90))).toBe(1);
  });
});

describe("the list of campaigns", () => {
  const made = async (count: number) => {
    for (let i = 1; i <= count; i++) {
      const c = await createCampaign(`C${i}`);
      await db.update(campaigns).set({ createdAt: midnight(100 - i), status: i % 2 ? "sent" : "draft" }).where(eq(campaigns.id, c.id));
    }
  };
  const names = async (...a: Parameters<typeof listCampaignPage>) => (await listCampaignPage(...a)).rows.map((c) => c.name);

  it("comes a page at a time, newest first, and says how many pages there are", async () => {
    await made(5);
    const [f] = await db.insert(flows).values({ name: "Welcome", trigger: { type: "subscribed" }, status: "live" }).returning();
    await db.update(campaigns).set({ flowId: f.id }).where(eq(campaigns.id, (await createCampaign("Flow email")).id));
    expect(await listCampaignPage(undefined, 1, 2)).toMatchObject({ total: 5, page: 1, pages: 3 });
    expect([await names(undefined, 1, 2), await names(undefined, 2, 2), await names(undefined, 3, 2)]).toEqual([["C5", "C4"], ["C3", "C2"], ["C1"]]);
    expect(await names(["sent"], 1, 2)).toEqual(["C5", "C3"]);
    expect(await listCampaignPage(["draft"], 1, 2)).toMatchObject({ total: 2, pages: 1 });
  });

  it("shows the nearest page there is when the asked one does not exist", async () => {
    await made(3);
    expect(await listCampaignPage(undefined, 9, 2)).toMatchObject({ page: 2, rows: [{ name: "C1" }] });
    for (const wrong of [0, -4, NaN, 1.7]) expect(await listCampaignPage(undefined, wrong, 2)).toMatchObject({ page: 1, rows: [{ name: "C3" }, { name: "C2" }] });
    expect(await listCampaignPage(undefined, 1e30, 2)).toMatchObject({ page: 2 });
    expect(await listCampaignPage(["scheduled"], 2, 2)).toEqual({ rows: [], total: 0, page: 1, pages: 1 });
  });

  it("leaves the emails themselves where they are", async () => {
    const c = await createCampaign("Long");
    await updateCampaign(c.id, { subject: "Hello", mode: "html", html: "<p>long</p>" });
    const [row] = (await listCampaignPage()).rows;
    expect(row).toMatchObject({ id: c.id, subject: "Hello", mode: "html", status: "draft" });
    for (const k of ["html", "blocks", "posts", "styles"]) expect(row).not.toHaveProperty(k);
  });

  it("counts without looking for unsubscribes when the list does not show them", async () => {
    const c = await createCampaign("News");
    const [s] = await db.insert(sends).values([{ campaignId: c.id, email: "a@example.com", status: "sent" as const, sentAt: midnight(1), firstOpenedAt: midnight(0) }, { campaignId: c.id, email: "b@example.com", status: "bounced" as const, sentAt: midnight(1) }]).returning();
    await db.insert(events).values({ campaignId: c.id, sendId: s.id, kind: "unsubscribe" });
    const { unsubscribed, ...others } = await campaignStats(c.id);
    expect(unsubscribed).toBe(1);
    expect((await listStats([c.id], { unsubscribed: false })).get(c.id)).toEqual(others);
    expect(await timesRead("events", () => listStats([c.id]))).toBeGreaterThan(0);
    expect(await timesRead("events", () => listStats([c.id], { unsubscribed: false }))).toBe(0);
    const empty = await createCampaign("Empty");
    expect(Object.values((await listStats([empty.id], { unsubscribed: false })).get(empty.id)!)).toEqual(new Array(10).fill(0));
  });
});

describe("the sizes in a list of saved filters", () => {
  const VIP = parseFilter({ version: 1, match: "all", conditions: [{ type: "tag", op: "has", tag: "vip" }] });
  const sizes = async (opts?: { live: boolean }) => (await listSavedFilters(opts)).map((f) => f.count);
  const vip = async () => void (await setTags((await makeContact()).id, ["vip"]));

  it("are the ones written down last, and counted anew only on request", async () => {
    await vip();
    const id = await upsertSavedFilter({ name: "VIP", filter: VIP });
    await db.insert(segmentSizes).values({ filterId: id, day: iso(midnight(1)), people: 9 });
    await vip();
    expect(await sizes()).toEqual([1]);
    expect(await sizes({ live: true })).toEqual([2]);
    await upsertSavedFilter({ id, name: "VIP", filter: VIP });
    expect(await sizes()).toEqual([2]);
  });

  it("are counted again after an import", async () => {
    await upsertSavedFilter({ name: "VIP", filter: VIP });
    expect(await sizes()).toEqual([0]);
    await runImport(await createImport({ fileName: "a.csv", csv: "email,tags\na@example.com,vip\nb@example.com,vip\nc@example.com,\n", mapping: { email: "email", tags: "tags" } }));
    expect(await sizes()).toEqual([2]);
  });

  it("are counted again for every filter the changed one is part of, at any distance", async () => {
    await vip();
    await vip();
    await setTags((await makeContact()).id, ["tea"]);
    const inside = (filterId: string) => parseFilter({ version: 1, match: "all", conditions: [{ type: "segment", op: "in", segment: filterId, name: "Inside" }] });
    const tag = (t: string) => parseFilter({ version: 1, match: "all", conditions: [{ type: "tag", op: "has", tag: t }] });
    const id = await upsertSavedFilter({ name: "VIP", filter: VIP });
    const outer = await upsertSavedFilter({ name: "Outer", filter: inside(id) });
    await upsertSavedFilter({ name: "Outermost", filter: inside(outer) });
    await upsertSavedFilter({ name: "Other", filter: VIP });
    const named = async () => Object.fromEntries((await listSavedFilters()).map((f) => [f.name, f.count]));
    expect(await named()).toEqual({ VIP: 2, Outer: 2, Outermost: 2, Other: 2 });
    await upsertSavedFilter({ id, name: "VIP", filter: tag("tea") });
    expect(await named()).toEqual({ VIP: 1, Outer: 1, Outermost: 1, Other: 2 });
  });

  it("do not make a save fail when counting a filter around it does", async () => {
    await vip();
    const id = await upsertSavedFilter({ name: "VIP", filter: VIP });
    const outer = await upsertSavedFilter({ name: "Outer", filter: parseFilter({ version: 1, match: "all", conditions: [{ type: "segment", op: "in", segment: id, name: "VIP" }] }) });
    const real = growth.recordSize;
    vi.spyOn(growth, "recordSize").mockImplementation(async (filterId, ...rest) => {
      if (filterId === outer) throw new Error("gone by now");
      return real(filterId, ...rest);
    });
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await upsertSavedFilter({ id, name: "Best", filter: VIP })).toBe(id);
    expect(said).toHaveBeenCalledWith(expect.stringContaining("could not count"), outer, "gone by now");
  });

  it("are counted when none was written down since the conditions last changed", async () => {
    await vip();
    const id = await upsertSavedFilter({ name: "VIP", filter: VIP });
    await db.delete(segmentSizes);
    expect(await sizes()).toEqual([1]);
    await db.insert(segmentSizes).values({ filterId: id, day: iso(midnight(3)), people: 9 });
    expect(await sizes()).toEqual([1]);
    // A filter from before the app kept that date.
    await db.update(savedFilters).set({ countedSince: null }).where(eq(savedFilters.id, id));
    expect(await sizes()).toEqual([9]);
  });
});

describe("automatic opens", () => {
  it("go after 30 days, in the nightly round, and nothing else goes with them", async () => {
    const c = await createCampaign("News");
    const [s] = await db.insert(sends).values({ campaignId: c.id, email: "a@example.com", status: "sent", sentAt: midnight(400) }).returning();
    const put = (kind: "open" | "click" | "unsubscribe" | "auto_open", back: number) => db.insert(events).values({ campaignId: c.id, sendId: s.id, kind, createdAt: new Date(Date.now() - back * DAY) });
    const left = async () => (await db.select().from(events)).map((e) => `${e.kind} ${Math.round((Date.now() - e.createdAt.getTime()) / DAY)}`).sort();
    for (const kind of ["open", "click", "unsubscribe"] as const) await put(kind, 400);
    await put("auto_open", 31);
    await put("auto_open", 29);
    const kept = ["auto_open 29", "click 400", "open 400", "unsubscribe 400"];
    expect(await pruneAutoOpens()).toBe(1);
    expect(await left()).toEqual(kept);
    await put("auto_open", 31);
    await minuteRound(new Date("2026-12-07T03:00:20Z"), { advance: async () => {} });
    expect(await left()).toEqual(kept);
  });

  it("do not hold up the rest of the night when clearing them fails", async () => {
    vi.spyOn(campaignEvents, "pruneAutoOpens").mockRejectedValue(new Error("disk full"));
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    const winback = vi.spyOn(flowEngine, "enterWinback");
    const advance = vi.fn(async () => {});
    await minuteRound(new Date("2026-12-07T03:00:20Z"), { advance });
    expect(said).toHaveBeenCalledWith(expect.stringContaining("automatic opens"), "disk full");
    expect(winback).toHaveBeenCalledTimes(1);
    expect(advance).toHaveBeenCalledTimes(1);
  });
});

describe("the once-a-minute look for emails that got stuck", () => {
  it.each([
    ["sending", "sends_claimed"],
    ["handing", "sends_handing"],
  ])("finds those that are %s through a small index of its own", async (status, index) => {
    // The very statements the worker runs, not a copy of them.
    const spy = vi.spyOn(db, "execute");
    await recoverStuckSends();
    const asked = spy.mock.calls.map((c) => c[0] as SQL);
    spy.mockRestore();
    // Enough emails that went out: on an empty table every way costs the same, and Postgres takes any.
    const c = await createCampaign("Big");
    await db.execute(sql`insert into sends (campaign_id, email, status, claimed_at, handed_at, sent_at) select ${c.id}::uuid, 'p' || n || '@example.com', 'sent', now(), now(), now() from generate_series(1, 5000) n`);
    await db.execute(sql`analyze sends`);
    const plans: string[] = [];
    for (const q of asked) plans.push(JSON.stringify((await db.execute(sql`explain ${q}`)).rows));
    const updates = plans.filter((p) => p.includes("Update on sends"));
    expect(updates).toHaveLength(2);
    expect(updates.filter((p) => p.includes(`${index} `))).toHaveLength(1);
    const def = await db.execute<{ indexdef: string }>(sql`select indexdef from pg_indexes where indexname = ${index}`);
    expect(def.rows[0].indexdef).toContain(`WHERE (status = '${status}'`);
  });
});
