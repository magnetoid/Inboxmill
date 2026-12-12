// Reminders before something a person bought runs out.
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { flowRuns, flows, orders, products } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { setStatus } from "@/lib/contacts/service";
import { advanceFlows } from "@/lib/flows/engine";
import { productFinder } from "@/lib/shop/personal";
import { computeProductGaps, enterRefills, listGaps } from "@/lib/shop/refill";
import { stopBoss } from "@/lib/queue";

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);
let n = 0;
const buy = (contactId: string | null, daysAgo: number, productId = "1", over: Partial<typeof orders.$inferInsert> = {}, quantity = 1) =>
  db.insert(orders).values({ externalId: `o${++n}`, number: `${n}`, email: null, contactId, status: "completed", totalCents: 1000, currency: "EUR", placedAt: ago(daysAgo), items: [{ productId, name: "Tea", quantity, totalCents: 1000 }], ...over }).returning();

describe("running out", () => {
  let tea: string;
  beforeEach(async () => {
    await resetDb();
    [{ id: tea }] = await db.insert(products).values({ externalId: "1", name: "Tea", sku: "tea", priceCents: 1000, url: "https://shop.example.com/tea", status: "publish" }).returning();
  });
  afterAll(stopBoss);

  /** Three people who bought the product again after 30 days, twice each. */
  async function learn(productId = "1") {
    for (let i = 0; i < 3; i++) {
      const c = await makeContact();
      for (const d of [300, 270, 240]) await buy(c.id, d, productId);
    }
  }
  const live = async (daysBefore = 3) => (await db.insert(flows).values({ name: "Refill", status: "live", trigger: { type: "replenish", daysBefore }, steps: [{ id: "w", type: "wait", amount: 1, unit: "days" }] }).returning())[0].id;
  const entered = async () => (await db.select().from(flowRuns)).map((r) => [r.contactId, r.entryKey]);

  it("learns how long one piece lasts, from people who bought again", async () => {
    await learn();
    const double = await makeContact();
    await buy(double.id, 200, "1", {}, 2);
    await buy(double.id, 140); // 60 days for two
    await computeProductGaps();
    expect(await listGaps()).toEqual([{ product: "Tea", days: 30, people: 4 }]);
  });

  it("needs enough people, and a gap that makes sense", async () => {
    const c = await makeContact();
    for (let d = 300; d > 60; d -= 30) await buy(c.id, d);
    for (let i = 0; i < 3; i++) {
      const p = await makeContact();
      for (const d of [102, 101, 100]) await buy(p.id, d, "2"); // the same thing three days in a row
      for (const d of [300, 270, 240]) await buy(p.id, d, "3", { status: "cancelled" });
    }
    await computeProductGaps();
    expect(await listGaps()).toEqual([]);
  });

  it("reminds a person before theirs runs out, once for an order", async () => {
    await learn();
    await computeProductGaps();
    await live(3);
    const due = await makeContact({ email: "due@example.com" });
    const [o] = await buy(due.id, 28);
    const early = await makeContact();
    await buy(early.id, 20);
    const late = await makeContact();
    await buy(late.id, 60);
    const two = await makeContact();
    await buy(two.id, 28, "1", {}, 2);
    const gone = await makeContact();
    await buy(gone.id, 28);
    await setStatus(gone.id, "unsubscribed");
    expect(await enterRefills()).toBe(1);
    expect(await entered()).toEqual([[due.id, `refill:${tea}:${o.id}`]]);
    expect(await enterRefills()).toBe(0);
    expect(await productFinder().subject({ contactId: due.id, entryKey: `refill:${tea}:${o.id}` })).toMatchObject({ name: "Tea" });
  });

  it("stays quiet about what cannot be bought", async () => {
    await learn();
    await computeProductGaps();
    await live();
    await buy((await makeContact()).id, 28);
    await db.update(products).set({ inStock: false });
    expect(await enterRefills()).toBe(0);
  });

  it("stops when the person buys it again", async () => {
    await learn();
    await computeProductGaps();
    const id = await live();
    await db.update(flows).set({ steps: [{ id: "w", type: "wait", amount: 1, unit: "days" }, { id: "p", type: "push", title: "Tea", text: "Low?", url: "https://shop.example.com" }] }).where(eq(flows.id, id));
    const c = await makeContact();
    await buy(c.id, 28);
    await enterRefills();
    await advanceFlows();
    await buy(c.id, -0.01);
    await advanceFlows(new Date(Date.now() + 2 * DAY));
    expect((await db.select().from(flowRuns))[0]).toMatchObject({ status: "left", reason: "Ordered." });
  });
});
