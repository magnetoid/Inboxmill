import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { contacts, orders, predictions, shops } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { wooOrder } from "./helpers/woo";
import { filterToSql, parseFilter, type Condition } from "@/lib/contacts/filter";
import { describeFilter } from "@/lib/contacts/filter-types";
import { storeOrder } from "@/lib/shop/sync";
import { computePredictions, getPrediction, predictionCounts } from "@/lib/predictions/compute";

const DAY = 86_400_000;
const NOW = new Date();
const ago = (n: number) => new Date(NOW.getTime() - n * DAY).toISOString().slice(0, 19);
const who = async (...conditions: Condition[]) => {
  const f = parseFilter({ version: 1, match: "all", conditions });
  return (await db.select({ email: contacts.email }).from(contacts).where(await filterToSql(f)).orderBy(contacts.email)).map((r) => r.email.split("@")[0]);
};
const words = (c: Condition) => describeFilter({ version: 1, match: "all", conditions: [c] }).replace("Subscribed people who match all of: ", "");
let n = 0;
const order = (email: string, daysAgo: number, total = "20.00", extra: Record<string, unknown> = {}) => storeOrder(wooOrder(++n, email, { date_created_gmt: ago(daysAgo), total, ...extra }));

describe("predictions", () => {
  let ids: Record<string, string>;
  beforeEach(async () => {
    await resetDb();
    n = 0;
    await db.insert(shops).values({ url: "https://shop.example.com", consumerKey: "ck", secret: "x", currency: "EUR" });
    ids = {};
    for (const name of ["regular", "once", "lost", "refunds", "dollars", "nobody"]) ids[name] = (await makeContact({ email: `${name}@example.com` })).id;
    // regular: every 30 days, last 30 days ago. once: one order 100 days ago. lost: two orders, the last 370 days ago.
    for (const d of [90, 60, 30]) await order("regular@example.com", d);
    await order("once@example.com", 100, "30.00");
    for (const d of [400, 370]) await order("lost@example.com", d, "50.00");
    await order("refunds@example.com", 5, "99.00", { status: "refunded" });
    await order("dollars@example.com", 5, "99.00", { currency: "USD" });
  });

  it("works out the gap, the next order, the risk and the expected spend from the person's own orders", async () => {
    expect(await computePredictions(NOW)).toBe(3);
    // Too few gaps in the whole shop (3), so the typical gap is 60 days. Own gaps 30 and 30: (30 + 30 + 60) / 3 = 40.
    const p = (await getPrediction(ids.regular))!;
    expect(p).toMatchObject({ orders: 3, avgOrderCents: 2000, risk: "low", currency: "EUR" });
    expect(p.gapDays).toBeCloseTo(40, 1);
    expect(Math.abs(p.nextOrderAt.getTime() - (NOW.getTime() + 10 * DAY))).toBeLessThan(DAY / 100);
    expect(Math.abs(p.expectedCents - Math.round(2000 * (365 / 40) * 0.9))).toBeLessThanOrEqual(5);
  });

  it("uses the shop's typical customer for someone with one order, and says how many orders it rests on", async () => {
    await computePredictions(NOW);
    const p = (await getPrediction(ids.once))!;
    expect(p).toMatchObject({ orders: 1, avgOrderCents: 3000, risk: "medium" }); // 100 days since, gap 60: 1.67
    expect(p.gapDays).toBeCloseTo(60, 1);
    // 2 of the 3 buyers came back: 3000 × 365/60 × 0.5 (medium) × 2/3
    expect(Math.abs(p.expectedCents - Math.round(3000 * (365 / 60) * 0.5 * (2 / 3)))).toBeLessThanOrEqual(5);
  });

  it("marks someone long overdue as high risk", async () => {
    await computePredictions(NOW);
    const p = (await getPrediction(ids.lost))!;
    expect(p.gapDays).toBeCloseTo(45, 1); // (30 + 60) / 2
    expect(p.risk).toBe("high");
    expect(p.nextOrderAt.getTime()).toBeLessThan(NOW.getTime());
    expect(await predictionCounts()).toEqual({ low: 1, medium: 1, high: 1 });
  });

  it("leaves out people with no order that counts: refunded, another currency, none", async () => {
    await computePredictions(NOW);
    for (const name of ["refunds", "dollars", "nobody"]) expect(await getPrediction(ids[name])).toBeNull();
  });

  it("uses the shop's own middle gap once there are five gaps, and never a gap under a day", async () => {
    const fan = await makeContact({ email: "fan@example.com" });
    for (const d of [50, 40, 30, 20, 10, 0]) await order("fan@example.com", d);
    const twice = await makeContact({ email: "twice@example.com" });
    await order("twice@example.com", 3);
    await order("twice@example.com", 3);
    await computePredictions(NOW);
    // Gaps in the shop: 30, 30, 30, 10 ×5, 0. The middle one is 10.
    expect((await getPrediction(fan.id))!.gapDays).toBeCloseTo(10, 1);
    expect((await getPrediction(ids.once))!.gapDays).toBeCloseTo(10, 1);
    const t = (await getPrediction(twice.id))!;
    expect(t.gapDays).toBeCloseTo(5, 1); // (0 + 10) / 2
    expect(Number.isFinite(t.expectedCents)).toBe(true);
    await db.update(orders).set({ placedAt: new Date(NOW.getTime() - 3 * DAY) }).where(eq(orders.contactId, fan.id));
    await computePredictions(NOW);
    expect((await getPrediction(fan.id))!.gapDays).toBeGreaterThanOrEqual(1);
  });

  it("forgets a prediction when the orders are gone, and replaces rather than piles up", async () => {
    await computePredictions(NOW);
    await computePredictions(NOW);
    expect(await db.select().from(predictions)).toHaveLength(3);
    await db.delete(orders).where(eq(orders.contactId, ids.once));
    expect(await computePredictions(NOW)).toBe(2);
    expect(await getPrediction(ids.once)).toBeNull();
  });

  it("filters on risk, the next order and the expected spend", async () => {
    await computePredictions(NOW);
    expect(await who({ type: "churn_risk", risk: "high" })).toEqual(["lost"]);
    expect(await who({ type: "churn_risk", risk: "low" })).toEqual(["regular"]);
    expect(await who({ type: "next_order", days: 14 })).toEqual(["lost", "once", "regular"]); // overdue counts
    expect(await who({ type: "next_order", days: 5 })).toEqual(["lost", "once"]);
    expect(await who({ type: "expected_spend", min: 100 })).toEqual(["regular"]);
    expect(await who({ type: "expected_spend", min: 1 })).toEqual(["lost", "once", "regular"]);
    expect(words({ type: "churn_risk", risk: "high" })).toBe("are at high risk of not ordering again");
    expect(words({ type: "next_order", days: 7 })).toBe("are expected to order within 7 days");
    expect(words({ type: "expected_spend", min: 100 })).toBe("are expected to spend at least 100 in the next 12 months");
    expect(() => parseFilter({ version: 1, match: "all", conditions: [{ type: "churn_risk", risk: "extreme" }] })).toThrow();
  });
});
