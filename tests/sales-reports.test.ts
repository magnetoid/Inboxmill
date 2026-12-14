// Where sales come from, what sells, and what a customer is worth.
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { campaigns, flows, formSignups, forms, orders, productPairs, products, sends, shops } from "@/db/schema";
import { createCampaign } from "@/lib/campaigns/service";
import { boughtTogether, customerValue, firstPurchases, flowSales, formSales, productSales, sales } from "@/lib/reports/sales";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);
let n = 0;
type Line = { productId: string; name: string; quantity: number; totalCents?: number };
const order = async (email: string | null, days: number, totalCents: number, extra: Partial<typeof orders.$inferInsert> & { items?: Line[] } = {}) => {
  n += 1;
  await db.insert(orders).values({ externalId: `o${n}`, number: String(n), email, status: "completed", totalCents, currency: "EUR", placedAt: ago(days), ...extra });
};
const line = (productId: string, totalCents?: number, quantity = 1): Line => ({ productId, name: `Old ${productId}`, quantity, ...(totalCents === undefined ? {} : { totalCents }) });
const shop = () => db.insert(shops).values({ url: "https://shop.example.com", consumerKey: "ck", secret: "x", currency: "EUR" });
const flowWithEmail = async (name: string) => {
  const [f] = await db.insert(flows).values({ name, trigger: { type: "subscribed" }, steps: [] }).returning();
  const c = await createCampaign(`${name} email`);
  await db.update(campaigns).set({ flowId: f.id });
  return { f, c };
};

beforeEach(async () => {
  await resetDb();
  await shop();
});

describe("where sales come from", () => {
  it("splits them into flows, campaigns and the rest, and into new and returning customers", async () => {
    const { c: flowMail } = await flowWithEmail("Welcome");
    const mail = await createCampaign("Winter");
    await order("a@example.com", 200, 9900);
    await order("a@example.com", 2, 1000, { campaignId: mail.id });
    await order("b@example.com", 3, 2000, { campaignId: flowMail.id });
    await order("b@example.com", 1, 500);
    await order(null, 1, 300);
    await order("c@example.com", 1, 7777, { status: "refunded" });
    await order("c@example.com", 1, 8888, { currency: "USD" });
    const r = await sales(30);
    expect(r.all).toEqual({ orders: 4, revenueCents: 3800 });
    expect(r.campaigns).toEqual({ orders: 1, revenueCents: 1000 });
    expect(r.flows).toEqual({ orders: 1, revenueCents: 2000 });
    expect(r.rest).toEqual({ orders: 2, revenueCents: 800 });
    expect(r.fresh).toEqual({ orders: 1, revenueCents: 2000 });
    expect(r.returning).toEqual({ orders: 2, revenueCents: 1500 });
    expect(r).toMatchObject({ shop: true, currency: "EUR" });
  });

  it("lists each flow and each form with what it brought in the period", async () => {
    const { f, c } = await flowWithEmail("Welcome");
    await db.insert(sends).values({ campaignId: c.id, email: "a@example.com", status: "sent", sentAt: ago(1), firstClickedAt: ago(1) });
    await order("a@example.com", 1, 1200, { campaignId: c.id });
    await order("a@example.com", 60, 5000, { campaignId: c.id });
    expect(await flowSales(30)).toEqual([{ id: f.id, name: "Welcome", sent: 1, clicked: 1, orders: 1, revenueCents: 1200 }]);

    const [form] = await db.insert(forms).values({ name: "Popup", kind: "popup", content: {} as never, trigger: {} as never }).returning();
    await db.insert(forms).values({ name: "Never used", kind: "popup", content: {} as never, trigger: {} as never });
    const a = await makeContact({ email: "new@example.com" });
    const old = await makeContact({ email: "old@example.com" });
    await db.insert(formSignups).values([{ formId: form.id, contactId: a.id, at: ago(5) }, { formId: form.id, contactId: old.id, at: ago(50) }]);
    await order("new@example.com", 6, 111, { contactId: a.id }); // before signing up
    await order("new@example.com", 2, 700, { contactId: a.id });
    await order("old@example.com", 2, 300, { contactId: old.id });
    expect(await formSales(30)).toEqual([{ id: form.id, name: "Popup", signups: 1, orders: 2, revenueCents: 1000 }]);
  });
});

describe("what sells", () => {
  it("counts pieces, orders, sales and who bought it again, under the shop's name for it", async () => {
    await db.insert(products).values({ externalId: "tea", name: "Green tea" });
    await order("a@example.com", 100, 1000, { items: [line("tea", 1000)] });
    await order("a@example.com", 2, 3000, { items: [line("tea", 2000, 2), line("cup", 1000)] });
    await order("b@example.com", 1, 1000, { items: [line("tea", 1000), line("tea", 0)] });
    await order("c@example.com", 1, 500, { items: [line("lid")] });
    const rows = await productSales(30);
    expect(rows).toEqual([
      { product: "tea", name: "Green tea", pieces: 4, orders: 2, revenueCents: 3000, buyers: 2, again: 1 },
      { product: "cup", name: "Old cup", pieces: 1, orders: 1, revenueCents: 1000, buyers: 1, again: 0 },
      { product: "lid", name: "Old lid", pieces: 1, orders: 1, revenueCents: null, buyers: 1, again: 0 },
    ]);
  });

  it("shows each pair once, the most common first", async () => {
    await db.insert(products).values([{ externalId: "a", name: "Tea" }, { externalId: "b", name: "Cup" }, { externalId: "c", name: "Pot" }]);
    await db.insert(productPairs).values([{ product: "a", other: "b", people: 5 }, { product: "b", other: "a", people: 5 }, { product: "c", other: "a", people: 9 }, { product: "a", other: "gone", people: 50 }]);
    expect(await boughtTogether()).toEqual([{ one: "Tea", other: "Pot", people: 9 }, { one: "Tea", other: "Cup", people: 5 }]);
  });

  it("compares first purchases over the same 90 days for everyone", async () => {
    for (const p of ["a", "b", "c"]) await order(`${p}@example.com`, 200, 1000, { items: [line("tea", 1000)] });
    await order("a@example.com", 150, 2000, { items: [line("cup", 2000)] });
    await order("a@example.com", 10, 9000); // 190 days later: too late to count
    await order("d@example.com", 200, 100, { items: [line("cup", 100)] }); // one person says nothing
    await order("new@example.com", 5, 5000, { items: [line("tea", 5000)] }); // has not had 90 days
    expect(await firstPurchases()).toEqual({ people: 4, averageCents: 1275, products: [{ product: "tea", name: "Old tea", people: 3, again: 1, averageCents: 1667 }] });
  });
});

describe("what a customer is worth", () => {
  const now = new Date("2026-12-14T12:00:00Z");
  const at = (iso: string) => ({ placedAt: new Date(`${iso}T10:00:00Z`) });
  it("follows each quarter's new customers, and leaves a window open until all have had it", async () => {
    await order("a@example.com", 0, 1000, at("2026-01-10"));
    await order("a@example.com", 0, 500, at("2026-02-01"));
    await order("a@example.com", 0, 700, at("2026-06-01"));
    await order("b@example.com", 0, 2000, at("2026-03-31"));
    await order("c@example.com", 0, 4000, at("2026-11-01"));
    await order("old@example.com", 0, 4000, at("2020-11-01"));
    const v = await customerValue(now);
    expect(v.quarters).toEqual([
      { quarter: "2026-Q1", people: 2, firstCents: 1500, after: [1750, 1750, 2100, null] },
      { quarter: "2026-Q4", people: 1, firstCents: 4000, after: [null, null, null, null] },
    ]);
    expect(v).toMatchObject({ people: 4, averageCents: 3050, ordersEach: 1.5, orderCents: 2033 });
  });
  it("is empty without orders", async () => {
    expect(await customerValue(now)).toMatchObject({ people: 0, averageCents: 0, quarters: [] });
    expect(await firstPurchases()).toEqual({ people: 0, averageCents: 0, products: [] });
    expect((await sales(30)).all).toEqual({ orders: 0, revenueCents: 0 });
  });
});
