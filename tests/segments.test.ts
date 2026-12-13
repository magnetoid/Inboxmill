import { beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { contacts, events, sends, shops } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { wooOrder } from "./helpers/woo";
import { filterToSql, parseFilter, type Condition } from "@/lib/contacts/filter";
import { describeFilter } from "@/lib/contacts/filter-types";
import { storeOrder } from "@/lib/shop/sync";
import { addSite } from "@/lib/site/sites";
import { identify, recordEvent } from "@/lib/site/events";
import { createCampaign } from "@/lib/campaigns/service";

const ago = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 19);
const who = async (...conditions: Condition[]) => {
  const f = parseFilter({ version: 1, match: "all", conditions });
  return (await db.select({ email: contacts.email }).from(contacts).where(await filterToSql(f)).orderBy(contacts.email)).map((r) => r.email.split("@")[0]);
};
const words = (c: Condition) => describeFilter({ version: 1, match: "all", conditions: [c] }).replace("Subscribed people who match all of: ", "");

describe("segments: conditions about orders, visits and email activity", () => {
  beforeEach(async () => {
    await resetDb();
    await db.insert(shops).values({ url: "https://shop.example.com", consumerKey: "ck", secret: "x", currency: "EUR" });
    for (const name of ["ana", "ben", "cy"]) await makeContact({ email: `${name}@example.com` });
    // ana: two recent orders (25 + 80) and an old one; ben: one refunded order; cy: nothing
    await storeOrder(wooOrder(1, "ana@example.com", { date_created_gmt: ago(3) }));
    await storeOrder(wooOrder(2, "ana@example.com", { date_created_gmt: ago(10), total: "80.00", line_items: [{ product_id: 7, name: "Teapot", quantity: 1, total: "80.00" }] }));
    await storeOrder(wooOrder(3, "ana@example.com", { date_created_gmt: ago(200), total: "10.00" }));
    await storeOrder(wooOrder(4, "ben@example.com", { date_created_gmt: ago(2), status: "refunded", line_items: [{ product_id: 7, name: "Teapot", quantity: 1, total: "80.00" }] }));
    await storeOrder(wooOrder(5, "ana@example.com", { date_created_gmt: ago(1), currency: "USD", total: "999.00" }));
  });

  it("counts orders, ever or in the last days, and only orders that count", async () => {
    expect(await who({ type: "orders", op: "at_least", count: 1 })).toEqual(["ana"]);
    expect(await who({ type: "orders", op: "at_least", count: 3, days: 30 })).toEqual(["ana"]); // the dollar order counts as an order
    expect(await who({ type: "orders", op: "exactly", count: 4 })).toEqual(["ana"]);
    expect(await who({ type: "orders", op: "at_most", count: 0 })).toEqual(["ben", "cy"]);
    expect(await who({ type: "orders", op: "at_most", count: 0, days: 2 })).toEqual(["ben", "cy"]);
    expect(words({ type: "orders", op: "at_least", count: 2, days: 30 })).toBe("placed at least 2 orders in the last 30 days");
    expect(words({ type: "orders", op: "at_most", count: 0 })).toBe("placed no orders");
    expect(words({ type: "orders", op: "exactly", count: 1 })).toBe("placed exactly 1 order");
  });

  it("adds up spending in the shop's currency", async () => {
    expect(await who({ type: "spent", op: "at_least", amount: 115 })).toEqual(["ana"]);
    expect(await who({ type: "spent", op: "at_least", amount: 115.01 })).toEqual([]);
    expect(await who({ type: "spent", op: "at_least", amount: 100, days: 30 })).toEqual(["ana"]);
    expect(await who({ type: "spent", op: "at_most", amount: 50, days: 5 })).toEqual(["ana", "ben", "cy"]);
    expect(words({ type: "spent", op: "at_least", amount: 100, days: 90 })).toBe("spent at least 100 in the last 90 days");
  });

  it("finds who bought a product", async () => {
    expect(await who({ type: "bought", op: "has", product: "7" })).toEqual(["ana"]);
    expect(await who({ type: "bought", op: "has", product: "7", days: 5 })).toEqual([]);
    expect(await who({ type: "bought", op: "has_not", product: "1" })).toEqual(["ben", "cy"]);
    expect(words({ type: "bought", op: "has", product: "7", name: "Teapot" })).toBe('bought "Teapot"');
    expect(words({ type: "bought", op: "has_not", product: "7", days: 30 })).toBe("did not buy product 7 in the last 30 days");
  });

  it("finds who visited the site or looked at a product", async () => {
    await addSite("shop.example.com");
    const [ben] = await db.select().from(contacts).where(sql`email = 'ben@example.com'`);
    await identify("11111111-1111-4111-8111-111111111111", ben.id);
    await recordEvent({ visitorId: "11111111-1111-4111-8111-111111111111", kind: "product_view", url: "https://shop.example.com/sencha", product: { id: "s1", name: "Sencha 100% organic_tea" } });
    expect(await who({ type: "visited", op: "has", days: 7 })).toEqual(["ben"]);
    expect(await who({ type: "visited", op: "has_not", days: 7 })).toEqual(["ana", "cy"]);
    expect(await who({ type: "viewed_product", op: "has", text: "sencha", days: 7 })).toEqual(["ben"]);
    expect(await who({ type: "viewed_product", op: "has", text: "100% organic_tea", days: 7 })).toEqual(["ben"]);
    expect(await who({ type: "viewed_product", op: "has", text: "1__% organic", days: 7 })).toEqual([]); // typed signs are plain text, not wildcards
    await db.execute(sql`update site_events set created_at = now() - interval '8 days'`);
    expect(await who({ type: "visited", op: "has", days: 7 })).toEqual([]);
    expect(words({ type: "viewed_product", op: "has", text: "sencha", days: 14 })).toBe('viewed a product with "sencha" in its name in the last 14 days');
    expect(words({ type: "visited", op: "has_not", days: 30 })).toBe("did not visit your site in the last 30 days");
  });

  it("finds who opened or clicked an email, and who was added lately", async () => {
    const camp = await createCampaign("News");
    const all = await db.select().from(contacts).orderBy(contacts.email);
    const made = await db.insert(sends).values(all.map((c) => ({ campaignId: camp.id, contactId: c.id, email: c.email, status: "sent" as const }))).returning();
    await db.insert(events).values([
      { sendId: made[0].id, campaignId: camp.id, kind: "open" },
      { sendId: made[0].id, campaignId: camp.id, kind: "click" },
      { sendId: made[1].id, campaignId: camp.id, kind: "open", createdAt: new Date(Date.now() - 40 * 86_400_000) },
    ]);
    expect(await who({ type: "email", op: "opened", days: 30 })).toEqual(["ana"]);
    expect(await who({ type: "email", op: "opened", days: 60 })).toEqual(["ana", "ben"]);
    expect(await who({ type: "email", op: "clicked", days: 30 })).toEqual(["ana"]);
    expect(await who({ type: "email", op: "not_opened", days: 30 })).toEqual(["ben", "cy"]);
    await db.execute(sql`update contacts set created_at = now() - interval '10 days' where email = 'cy@example.com'`);
    expect(await who({ type: "added", op: "within", days: 7 })).toEqual(["ana", "ben"]);
    expect(await who({ type: "added", op: "before", days: 7 })).toEqual(["cy"]);
    expect(words({ type: "email", op: "not_opened", days: 90 })).toBe("opened no email in the last 90 days");
    expect(words({ type: "added", op: "within", days: 7 })).toBe("was added in the last 7 days");
  });

  it("refuses numbers and texts that make no sense", async () => {
    const bad = [
      { type: "orders", op: "at_least", count: -1 },
      { type: "orders", op: "at_least", count: 1.5 },
      { type: "orders", op: "at_least", count: 1, days: 0 },
      { type: "orders", op: "at_least", count: 1, days: 100000 },
      { type: "spent", op: "at_least", amount: "100; drop table contacts" },
      { type: "spent", op: "at_least", amount: -5 },
      { type: "bought", op: "has", product: "7 or 1=1" },
      { type: "visited", op: "has" },
      { type: "viewed_product", op: "has", text: "", days: 7 },
      { type: "email", op: "ignored", days: 7 },
      { type: "added", op: "within", days: "7" },
      { type: "orders", op: "at_least", count: 1, extra: true },
    ];
    for (const c of bad) expect(() => parseFilter({ version: 1, match: "all", conditions: [c] }), JSON.stringify(c)).toThrow();
    expect(await db.select().from(contacts)).toHaveLength(3);
  });
});
