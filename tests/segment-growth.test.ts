import { beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { adAudiences, flows, groupMoves, predictions, savedFilters, segmentSizes, shops } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { parseFilter, type Condition } from "@/lib/contacts/filter";
import { runningUses, upsertSavedFilter } from "@/lib/contacts/saved-filters";
import { growthOf, recordSizes } from "@/lib/contacts/growth";
import { groupMovement, recordMoves } from "@/lib/predictions/moves";
import { setTags } from "@/lib/contacts/service";
import { newerFilter } from "@/lib/ads/service";
import { freezeFilter } from "@/lib/contacts/filter";

const DAY = 86_400_000;
const at = (days: number) => new Date(Date.now() - days * DAY);
const day = (d: Date) => d.toISOString().slice(0, 10);
const F = (...conditions: Condition[]) => parseFilter({ version: 1, match: "all", conditions });
const VIP = F({ type: "tag", op: "has", tag: "vip" });
const ids: Record<string, string> = {};

beforeEach(async () => {
  await resetDb();
  for (const name of ["ana", "ben", "cy", "dee"]) ids[name] = (await makeContact({ email: `${name}@example.com` })).id;
  await setTags(ids.ana, ["vip"]);
});

describe("how a segment grows", () => {
  it("writes its size down when it is saved, and once for each day", async () => {
    const id = await upsertSavedFilter({ name: "VIP", filter: VIP });
    expect(await db.select().from(segmentSizes)).toEqual([{ filterId: id, day: day(new Date()), people: 1 }]);
    await setTags(ids.ben, ["vip"]);
    await recordSizes();
    expect(await db.select().from(segmentSizes)).toEqual([{ filterId: id, day: day(new Date()), people: 2 }]);
  });

  it("compares only with sizes of the same conditions: a new name changes nothing, new conditions start again", async () => {
    const id = await upsertSavedFilter({ name: "VIP", filter: VIP });
    await db.update(savedFilters).set({ countedSince: at(40) }).where(eq(savedFilters.id, id));
    await db.insert(segmentSizes).values([{ filterId: id, day: day(at(35)), people: 9 }, { filterId: id, day: day(at(20)), people: 4 }, { filterId: id, day: day(at(1)), people: 3 }]);
    await upsertSavedFilter({ id, name: "Best customers", filter: VIP });
    expect((await growthOf([id], 30)).get(id)!.map((x) => x.people)).toEqual([4, 3, 1]);
    await upsertSavedFilter({ id, name: "Best customers", filter: F({ type: "tag", op: "has_not", tag: "vip" }) });
    expect((await growthOf([id], 30)).get(id)!.map((x) => x.people)).toEqual([3]);
  });

  it("forgets sizes older than 400 days, and one filter that fails does not stop the others", async () => {
    const id = await upsertSavedFilter({ name: "VIP", filter: VIP });
    const bad = await upsertSavedFilter({ name: "Bad", filter: VIP });
    await db.update(savedFilters).set({ filter: { nonsense: true } }).where(eq(savedFilters.id, bad));
    await db.insert(segmentSizes).values({ filterId: id, day: day(at(401)), people: 9 });
    await db.delete(segmentSizes).where(eq(segmentSizes.day, day(at(0))));
    await recordSizes();
    expect((await db.select().from(segmentSizes)).map((x) => [x.filterId, x.people])).toEqual([[id, 1]]);
  });
});

describe("how people move between customer groups", () => {
  const put = async (groups: Record<string, string>) => {
    await db.delete(predictions);
    for (const [name, customerGroup] of Object.entries(groups))
      await db.insert(predictions).values({ contactId: ids[name], orders: 1, avgOrderCents: 1000, gapDays: 30, lastOrderAt: at(1), nextOrderAt: at(-29), risk: "low", customerGroup, expectedCents: 1, computedAt: new Date() });
  };
  beforeEach(async () => void (await db.insert(shops).values({ url: "https://shop.example.com", currency: "EUR" })));

  it("the first look is no move; after that each change is written once", async () => {
    await put({ ana: "loyal", ben: "new" });
    await recordMoves(at(50));
    await put({ ana: "at_risk", ben: "new", cy: "new" });
    await recordMoves(at(20));
    await recordMoves(at(19));
    await put({ ana: "lost", ben: "new", cy: "new" });
    await recordMoves(at(2));
    expect((await db.select().from(groupMoves)).filter((g) => g.fromGroup !== g.toGroup)).toHaveLength(3);
    const month = await groupMovement(30);
    // Ana went from loyal to lost within the month, whatever she was in between. Cy became a customer.
    expect(month.moves).toEqual(expect.arrayContaining([{ from: "loyal", to: "lost", people: 1 }, { from: null, to: "new", people: 1 }]));
    expect(month.moves).toHaveLength(2);
    expect([month.in.lost, month.out.loyal, month.in.new, month.out.new, month.in.at_risk]).toEqual([1, 1, 1, 0, 0]);
    expect((await groupMovement(10)).moves).toEqual([{ from: "at_risk", to: "lost", people: 1 }]);
  });

  it("someone who comes back to where they were did not move", async () => {
    await put({ ana: "loyal" });
    await recordMoves(at(50));
    await put({ ana: "at_risk" });
    await recordMoves(at(20));
    await put({ ana: "loyal" });
    await recordMoves(at(5));
    expect((await groupMovement(30)).moves).toEqual([]);
  });

  it("a shop that is taken away moves nobody", async () => {
    await put({ ana: "loyal" });
    await recordMoves(at(5));
    await db.delete(shops);
    await db.delete(predictions);
    await recordMoves();
    expect(await db.select().from(groupMoves)).toHaveLength(1);
  });
});

describe("a segment that something already runs on", () => {
  const inside = (id: string): Condition => ({ type: "segment", op: "in", segment: id, name: "VIP" });
  it("names the live flows it reaches, also through another filter", async () => {
    const vip = await upsertSavedFilter({ name: "VIP", filter: VIP });
    const wide = await upsertSavedFilter({ name: "Wide", filter: F(inside(vip)) });
    await db.insert(flows).values([
      { name: "Welcome", status: "live", trigger: { type: "subscribe" }, steps: [{ id: "a", type: "check", filter: F(inside(wide)) }] },
      { name: "Draft", status: "draft", trigger: { type: "subscribe" }, rules: { only: F(inside(vip)) } },
    ]);
    expect(await runningUses(vip)).toEqual(["Welcome"]);
    expect(await runningUses(wide)).toEqual(["Welcome"]);
  });

  it("an ad audience keeps the segment as it was when the owner agreed to it", async () => {
    const vip = await upsertSavedFilter({ name: "VIP", filter: VIP });
    const wide = await upsertSavedFilter({ name: "Wide", filter: F(inside(vip)) });
    const [a] = await db.insert(adAudiences).values({ platform: "meta", name: "Wide", savedFilterId: wide, account: "act_1", filter: await freezeFilter(F(inside(vip))) }).returning();
    expect(await newerFilter(a)).toBeNull();
    await upsertSavedFilter({ id: vip, name: "VIP", filter: F({ type: "tag", op: "has_not", tag: "vip" }) });
    expect((await newerFilter(a))?.people).toBe(3);
  });
});

