import { beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, contacts, events, flows, forms, formSignups, groupMoves, links, products, savedFilters, sends, shops } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { wooOrder, wooProduct } from "./helpers/woo";
import { filterToSql, parseFilter, type Condition } from "@/lib/contacts/filter";
import { describeFilter } from "@/lib/contacts/filter-types";
import { deleteSavedFilter, getSavedFilter, upsertSavedFilter } from "@/lib/contacts/saved-filters";
import { countEngagement } from "@/lib/contacts/engagement";
import { storeOrder, storeProduct } from "@/lib/shop/sync";
import { addSite } from "@/lib/site/sites";
import { identify, recordEvent } from "@/lib/site/events";
import { createCampaign } from "@/lib/campaigns/service";
import { countCampaignRecipients } from "@/lib/campaigns/audience";
import { trackEvent } from "@/lib/events/custom";

const DAY = 86_400_000;
const ago = (n: number) => new Date(Date.now() - n * DAY).toISOString().slice(0, 19);
const F = (...conditions: Condition[]) => parseFilter({ version: 1, match: "all", conditions });
const who = async (...conditions: Condition[]) => (await db.select({ email: contacts.email }).from(contacts).where(await filterToSql(F(...conditions))).orderBy(contacts.email)).map((r) => r.email.split("@")[0]);
const words = (c: Condition) => describeFilter(F(c)).replace("Subscribed people who match all of: ", "");
const idOf = async (name: string) => (await db.select({ id: contacts.id }).from(contacts).where(eq(contacts.email, `${name}@example.com`)))[0].id;
const VISITOR = "11111111-1111-4111-8111-111111111111";

beforeEach(async () => {
  await resetDb();
  await db.insert(shops).values({ url: "https://shop.example.com", consumerKey: "ck", secret: "x", currency: "EUR" });
  for (const name of ["ana", "ben", "cy"]) await makeContact({ email: `${name}@example.com` });
});

describe("what people did", () => {
  it("orders: how many times, and where the order fits", async () => {
    await storeOrder(wooOrder(1, "ana@example.com", { date_created_gmt: ago(3), total: "25.00", shipping: { country: "RS", city: "Novi Sad" } }));
    await storeOrder(wooOrder(2, "ana@example.com", { date_created_gmt: ago(10), total: "80.00", line_items: [{ product_id: 7, name: "Teapot 100%", quantity: 1, total: "80.00" }] }));
    await storeOrder(wooOrder(3, "ben@example.com", { date_created_gmt: ago(100), total: "90.00" }));
    await storeOrder(wooOrder(4, "cy@example.com", { date_created_gmt: ago(2), total: "500.00", status: "refunded" }));
    await storeOrder(wooOrder(5, "cy@example.com", { date_created_gmt: ago(2), total: "500.00", currency: "USD" }));
    const big = { property: "total", op: "at_least", value: "80" } as const;
    expect(await who({ type: "did", what: "order", op: "at_least", count: 1, where: [big] })).toEqual(["ana", "ben"]); // 500 dollars are not 500 euros
    expect(await who({ type: "did", what: "order", op: "at_least", count: 1, days: 30, where: [big] })).toEqual(["ana"]);
    expect(await who({ type: "did", what: "order", op: "at_least", count: 2 })).toEqual(["ana"]);
    expect(await who({ type: "did", what: "order", op: "exactly", count: 0, where: [{ property: "product", op: "contains", value: "teapot 100%" }] })).toEqual(["ben", "cy"]);
    expect(await who({ type: "did", what: "order", op: "at_least", count: 1, where: [{ property: "city", op: "is", value: "novi sad" }, { property: "country", op: "is", value: "rs" }] })).toEqual(["ana"]);
    expect(words({ type: "did", what: "order", op: "at_least", count: 2, days: 30, where: [big] })).toBe("placed an order: at least 2 times in the last 30 days, where total is at least 80");
  });

  it("site activity, with its own properties", async () => {
    await addSite("shop.example.com");
    await identify(VISITOR, await idOf("ben"));
    for (const price of [5, 60, 70]) await recordEvent({ visitorId: VISITOR, kind: "add_to_cart", url: "https://shop.example.com/cart", product: { id: "s1", name: "Sencha", price } });
    const cart = (count: number, value: string): Condition => ({ type: "did", what: "add_to_cart", op: "at_least", count, days: 7, where: [{ property: "price", op: "at_least", value }] });
    expect(await who(cart(2, "50"))).toEqual(["ben"]);
    expect(await who(cart(3, "50"))).toEqual([]);
    expect(await who({ type: "did", what: "add_to_cart", op: "exactly", count: 0, days: 7 })).toEqual(["ana", "cy"]);
    expect(await who({ type: "did", what: "add_to_cart", op: "at_least", count: 1, where: [{ property: "product", op: "is", value: "sencha" }, { property: "url", op: "contains", value: "/cart" }] })).toEqual(["ben"]);
    expect(words({ type: "did", what: "add_to_cart", op: "exactly", count: 0, days: 7 })).toBe("put a product in the cart: never in the last 7 days");
  });

  it("a number is the same number however it is written", async () => {
    await storeOrder(wooOrder(1, "ana@example.com", { total: "20.00" }));
    await storeOrder(wooOrder(2, "ben@example.com", { total: "20.50" }));
    const total = (op: "is" | "is_not", value: string) => who({ type: "did", what: "order", op: "at_least", count: 1, where: [{ property: "total", op, value }] });
    expect(await total("is", "20")).toEqual(["ana"]);
    expect(await total("is", "20.5")).toEqual(["ben"]);
    expect(await total("is_not", "20")).toEqual(["ben"]);
    await trackEvent({ email: "ana@example.com", name: "Booked", properties: { guests: "4.0", room: "04" } });
    const booked = (property: string, value: string) => who({ type: "did", what: "custom", name: "Booked", op: "at_least", count: 1, where: [{ property, op: "is", value }] });
    expect(await booked("guests", "4")).toEqual(["ana"]);
    expect(await booked("guests", "four")).toEqual([]);
    expect(await booked("room", "04")).toEqual(["ana"]);
  });

  it("emails: which campaign, which link", async () => {
    const camp = await createCampaign("Spring sale");
    const [ana, ben] = [await idOf("ana"), await idOf("ben")];
    const made = await db.insert(sends).values([ana, ben].map((contactId, i) => ({ campaignId: camp.id, contactId, email: `${i}@example.com`, status: "sent" as const, sentAt: new Date() }))).returning();
    const [link] = await db.insert(links).values({ campaignId: camp.id, url: "https://shop.example.com/teapots" }).returning();
    await db.insert(events).values([
      { sendId: made[0].id, campaignId: camp.id, kind: "open" },
      { sendId: made[0].id, campaignId: camp.id, kind: "click", linkId: link.id },
      { sendId: made[1].id, campaignId: camp.id, kind: "auto_open" },
    ]);
    expect(await who({ type: "did", what: "email_sent", op: "at_least", count: 1, where: [{ property: "campaign", op: "is", value: "Spring Sale" }] })).toEqual(["ana", "ben"]);
    expect(await who({ type: "did", what: "email_open", op: "at_least", count: 1, days: 7 })).toEqual(["ana"]);
    expect(await who({ type: "did", what: "email_click", op: "at_least", count: 1, where: [{ property: "link", op: "contains", value: "teapots" }] })).toEqual(["ana"]);
    expect(await who({ type: "did", what: "email_click", op: "at_least", count: 1, where: [{ property: "link", op: "contains", value: "cups" }] })).toEqual([]);
  });

  it("the owner's own events, by any property", async () => {
    await trackEvent({ email: "ana@example.com", name: "Booked a table", properties: { guests: 6, place: "Garden" } });
    await trackEvent({ email: "ana@example.com", name: "Booked a table", properties: { guests: 2, place: "Garden" } });
    await trackEvent({ email: "ben@example.com", name: "Booked a table", properties: { guests: "many" } });
    const booked = (where: { property: string; op: "is" | "is_not" | "at_least" | "at_most"; value: string }[], count = 1): Condition => ({ type: "did", what: "custom", name: "Booked a table", op: "at_least", count, where });
    expect(await who(booked([]))).toEqual(["ana", "ben"]);
    expect(await who(booked([{ property: "guests", op: "at_least", value: "5" }]))).toEqual(["ana"]); // "many" is no number, and breaks nothing
    expect(await who(booked([{ property: "place", op: "is", value: "garden" }], 2))).toEqual(["ana"]);
    expect(await who(booked([{ property: "place", op: "is_not", value: "garden" }]))).toEqual(["ben"]);
    expect(words(booked([]))).toBe('did "Booked a table": at least 1 time');
  });
});

describe("who people are to the shop", () => {
  it("country and city, from the latest order with an address", async () => {
    await storeOrder(wooOrder(1, "ana@example.com", { date_created_gmt: ago(30), billing: { email: "ana@example.com", country: "DE", city: "Berlin" } }));
    await storeOrder(wooOrder(2, "ana@example.com", { date_created_gmt: ago(5), billing: { email: "ana@example.com", country: "DE", city: "Berlin" }, shipping: { country: "rs", city: "Beograd" } }));
    await storeOrder(wooOrder(3, "ana@example.com", { date_created_gmt: ago(1) }));
    await storeOrder(wooOrder(4, "ben@example.com", { billing: { email: "ben@example.com", country: "DE", city: "Berlin" } }));
    expect(await who({ type: "place", part: "country", op: "is", value: "RS" })).toEqual(["ana"]);
    expect(await who({ type: "place", part: "country", op: "is_not", value: "rs" })).toEqual(["ben", "cy"]);
    expect(await who({ type: "place", part: "city", op: "is", value: "berlin" })).toEqual(["ben"]);
    expect(words({ type: "place", part: "country", op: "is", value: "RS" })).toBe("last ordered to Serbia");
    expect(words({ type: "place", part: "city", op: "is_not", value: "Berlin" })).toBe("did not last order to Berlin");
  });

  it("bought from a category", async () => {
    await storeProduct(wooProduct(1, { categories: [{ id: 5, name: "Green tea" }, { id: 6, name: "Tea &amp; cakes" }] }));
    await storeProduct(wooProduct(7, { categories: [{ id: 8, name: "Pots" }] }));
    await storeOrder(wooOrder(1, "ana@example.com", { date_created_gmt: ago(40) }));
    await storeOrder(wooOrder(2, "ben@example.com", { date_created_gmt: ago(2), line_items: [{ product_id: 7, name: "Teapot", quantity: 1, total: "25.00" }] }));
    expect(await who({ type: "category", op: "has", category: "green TEA" })).toEqual(["ana"]);
    expect(await who({ type: "category", op: "has", category: "Tea & cakes" })).toEqual(["ana"]);
    expect(await who({ type: "category", op: "has", category: "Green tea", days: 30 })).toEqual([]);
    expect(await who({ type: "category", op: "has_not", category: "Pots" })).toEqual(["ana", "cy"]);
    // A change the shop sends without categories leaves them as they were.
    await storeProduct(wooProduct(7, { categories: undefined, price: "9.00" }));
    expect((await db.select().from(products).where(eq(products.externalId, "7")))[0].categories).toEqual(["Pots"]);
    expect(words({ type: "category", op: "has_not", category: "Pots", days: 30 })).toBe('bought nothing from "Pots" in the last 30 days');
  });

  it("average order, only for people who ordered", async () => {
    await storeOrder(wooOrder(1, "ana@example.com", { total: "20.00" }));
    await storeOrder(wooOrder(2, "ana@example.com", { total: "40.00" }));
    await storeOrder(wooOrder(3, "ben@example.com", { total: "90.00" }));
    expect(await who({ type: "average_order", op: "at_least", amount: 30 })).toEqual(["ana", "ben"]);
    expect(await who({ type: "average_order", op: "at_most", amount: 30 })).toEqual(["ana"]);
    expect(words({ type: "average_order", op: "at_least", amount: 30 })).toBe("spent at least 30 per order on average");
  });

  it("products of a Medusa shop can be asked about", async () => {
    expect(() => F({ type: "bought", op: "has", product: "prod_01H9" })).not.toThrow();
  });

  it("came into a customer group lately", async () => {
    const at = (days: number) => new Date(Date.now() - days * DAY);
    const [ana, ben, cy] = [await idOf("ana"), await idOf("ben"), await idOf("cy")];
    await db.insert(groupMoves).values([
      { contactId: ana, fromGroup: "loyal", toGroup: "at_risk", at: at(3) },
      { contactId: ben, fromGroup: "new", toGroup: "at_risk", at: at(40) },
      { contactId: cy, fromGroup: "at_risk", toGroup: "at_risk", at: at(1) }, // the first sight of them: no move
    ]);
    expect(await who({ type: "moved_group", to: "at_risk", days: 30 })).toEqual(["ana"]);
    expect(await who({ type: "moved_group", to: "at_risk", days: 60 })).toEqual(["ana", "ben"]);
    expect(await who({ type: "moved_group", to: "at_risk", from: "new", days: 60 })).toEqual(["ben"]);
    expect(words({ type: "moved_group", to: "at_risk", from: "loyal", days: 30 })).toBe('came into the customer group "At risk" from "Loyal" in the last 30 days');
  });
});

describe("what people agreed to and where they came from", () => {
  it("consent for each channel", async () => {
    await db.update(contacts).set({ phone: "+381641234567", smsConsentAt: new Date() }).where(eq(contacts.email, "ana@example.com"));
    await db.update(contacts).set({ whatsappConsentAt: new Date(), status: "unsubscribed" }).where(eq(contacts.email, "ben@example.com")); // a yes without a number reaches nobody
    await identify(VISITOR, await idOf("cy"));
    await db.execute(sql`insert into push_subscriptions (endpoint, p256dh, auth, visitor_id) values ('https://push.example.com/1', 'a', 'b', ${VISITOR})`);
    expect(await who({ type: "consent", channel: "email", op: "has" })).toEqual(["ana", "cy"]);
    expect(await who({ type: "consent", channel: "sms", op: "has" })).toEqual(["ana"]);
    expect(await who({ type: "consent", channel: "sms", op: "has_not" })).toEqual(["ben", "cy"]);
    expect(await who({ type: "consent", channel: "whatsapp", op: "has" })).toEqual([]);
    expect(await who({ type: "consent", channel: "push", op: "has" })).toEqual(["cy"]);
    expect(words({ type: "consent", channel: "sms", op: "has" })).toBe("agreed to SMS");
    expect(words({ type: "consent", channel: "push", op: "has_not" })).toBe("did not agree to notifications");
  });

  it("the form they signed up through, also once its activity is cleaned up", async () => {
    await addSite("shop.example.com");
    const form = async (name: string) =>
      (await db.insert(forms).values({ name, kind: "popup", content: { heading: "", text: "", button: "", success: "", askFirstName: false, background: "", ink: "", accent: "" }, trigger: { when: "delay", seconds: 1, percent: 0, pages: "", againAfterDays: 1 } }).returning())[0].id;
    const [popup, bar] = [await form("Popup"), await form("Bar")];
    await identify(VISITOR, await idOf("ana"));
    await recordEvent({ visitorId: VISITOR, kind: "form_submit", url: "https://shop.example.com/", formId: popup });
    await db.insert(formSignups).values({ formId: bar, contactId: await idOf("ben"), at: new Date(Date.now() - 300 * DAY) });
    expect(await who({ type: "signup_form", op: "has", form: popup, name: "Popup" })).toEqual(["ana"]);
    expect(await who({ type: "signup_form", op: "has", form: bar, name: "Bar" })).toEqual(["ben"]);
    expect(await who({ type: "signup_form", op: "has" })).toEqual(["ana", "ben"]);
    expect(await who({ type: "signup_form", op: "has_not" })).toEqual(["cy"]);
    expect(words({ type: "signup_form", op: "has", form: popup, name: "Popup" })).toBe('signed up through the form "Popup"');
    expect(words({ type: "signup_form", op: "has_not" })).toBe("did not sign up through a form");
  });

  it("the engagement score: counted from 90 days, older activity for half, machines for nothing", async () => {
    const camp = await createCampaign("News");
    const ids = [await idOf("ana"), await idOf("ben"), await idOf("cy")];
    const send = async (i: number, n: number) => (await db.insert(sends).values({ campaignId: camp.id, contactId: ids[i], email: `${i}-${n}@example.com`, status: "sent" }).returning())[0].id;
    for (const n of [1, 2]) await db.insert(events).values({ sendId: await send(0, n), campaignId: camp.id, kind: "open" });
    const clicked = await send(0, 3);
    await db.insert(events).values([{ sendId: clicked, campaignId: camp.id, kind: "click" }, { sendId: clicked, campaignId: camp.id, kind: "click" }]);
    await storeOrder(wooOrder(1, "ana@example.com", { date_created_gmt: ago(2) }));
    await db.insert(events).values({ sendId: await send(1, 1), campaignId: camp.id, kind: "click", createdAt: new Date(Date.now() - 60 * DAY) });
    await db.insert(events).values({ sendId: await send(2, 1), campaignId: camp.id, kind: "auto_open" });
    // Before the first count nobody has a score, and nobody fits.
    expect(await who({ type: "engagement", op: "at_most", score: 100 })).toEqual([]);
    await countEngagement();
    const scores = Object.fromEntries((await db.select().from(contacts)).map((c) => [c.email.split("@")[0], c.engagement]));
    // ana: 3 emails read (a click proves it was opened) 12 + 1 clicked 10 + an order 20. ben: half of 4 + 10.
    expect(scores).toEqual({ ana: 42, ben: 7, cy: 0 });
    expect(await who({ type: "engagement", op: "at_least", score: 40 })).toEqual(["ana"]);
    expect(await who({ type: "engagement", op: "at_most", score: 10 })).toEqual(["ben", "cy"]);
    expect(words({ type: "engagement", op: "at_least", score: 40 })).toBe("have an engagement score of at least 40");
  });
});

describe("in a segment, not in a segment", () => {
  const tagged = (tag: string) => F({ type: "tag", op: "has", tag });
  const segment = (id: string, op: "in" | "not_in" = "in", name = "VIP"): Condition => ({ type: "segment", op, segment: id, name });
  beforeEach(async () => {
    const { setTags } = await import("@/lib/contacts/service");
    await setTags(await idOf("ana"), ["vip"]);
    await setTags(await idOf("ben"), ["vip", "tea"]);
  });

  it("follows the other filter as it is now", async () => {
    const id = await upsertSavedFilter({ name: "VIP", filter: tagged("vip") });
    expect(await who(segment(id))).toEqual(["ana", "ben"]);
    expect(await who(segment(id, "not_in"))).toEqual(["cy"]);
    expect(await who(segment(id), { type: "tag", op: "has_not", tag: "tea" })).toEqual(["ana"]);
    await upsertSavedFilter({ id, name: "VIP", filter: tagged("tea") });
    expect(await who(segment(id))).toEqual(["ben"]);
    expect(words(segment(id, "not_in"))).toBe('are not in the segment "VIP"');
  });

  it("a filter that is gone matches nobody, either way", async () => {
    const gone = "99999999-9999-4999-8999-999999999999";
    expect(await who(segment(gone))).toEqual([]);
    expect(await who(segment(gone, "not_in"))).toEqual([]);
  });

  it("cannot lead back to itself", async () => {
    const a = await upsertSavedFilter({ name: "A", filter: tagged("vip") });
    const b = await upsertSavedFilter({ name: "B", filter: F(segment(a, "in", "A")) });
    await expect(upsertSavedFilter({ id: a, name: "A", filter: F(segment(b, "in", "B")) })).rejects.toThrow(/leads back/);
    await expect(upsertSavedFilter({ id: a, name: "A", filter: F(segment(a, "in", "A")) })).rejects.toThrow(/leads back/);
    // Even when the database holds such a circle, nobody matches and nothing hangs.
    await db.update(savedFilters).set({ filter: F(segment(b, "in", "B")) }).where(eq(savedFilters.id, a));
    expect(await who(segment(a))).toEqual([]);
  });

  it("is not deleted while something uses it, and says what does", async () => {
    const id = await upsertSavedFilter({ name: "VIP", filter: tagged("vip") });
    const other = await upsertSavedFilter({ name: "VIP without tea", filter: F(segment(id)) });
    const camp = await createCampaign("Spring sale");
    await db.update(campaigns).set({ filter: F(segment(id)) }).where(eq(campaigns.id, camp.id));
    await db.insert(flows).values({ name: "Welcome", status: "live", trigger: { type: "subscribe" }, rules: { only: F(segment(id)) } });
    const r = await deleteSavedFilter(id);
    expect(r).toEqual({ ok: false, usedBy: ["VIP without tea", "Spring sale", "Welcome"] });
    expect(await getSavedFilter(id)).not.toBeNull();
    await db.update(campaigns).set({ status: "sent" }).where(eq(campaigns.id, camp.id));
    await db.delete(flows);
    expect(await deleteSavedFilter(other)).toEqual({ ok: true });
    expect(await deleteSavedFilter(id)).toEqual({ ok: true }); // a campaign that already went out does not hold it
  });

  it("asks for people who stopped reading when the filter inside does", async () => {
    await db.update(contacts).set({ quietAt: new Date() }).where(eq(contacts.email, "ana@example.com"));
    const quiet = await upsertSavedFilter({ name: "Quiet", filter: F({ type: "quiet", op: "is" }) });
    const vip = await upsertSavedFilter({ name: "VIP", filter: tagged("vip") });
    expect(await countCampaignRecipients({ filter: F(segment(quiet, "in", "Quiet")) })).toBe(1);
    expect(await countCampaignRecipients({ filter: F(segment(vip)) })).toBe(1);
  });

  it("nobody can slip another filter in under a segment's name", async () => {
    const id = await upsertSavedFilter({ name: "VIP", filter: tagged("vip") });
    expect(() => parseFilter({ version: 1, match: "all", conditions: [{ ...segment(id), filter: { version: 1, match: "all", conditions: [] } }] })).toThrow();
  });
});

it("refuses what makes no sense", () => {
  const uuid = "99999999-9999-4999-8999-999999999999";
  const bad = [
    { type: "did", what: "flew", op: "at_least", count: 1 },
    { type: "did", what: "custom", op: "at_least", count: 1 }, // which event?
    { type: "did", what: "order", name: "x", op: "at_least", count: 1 },
    { type: "did", what: "order", op: "at_least", count: -1 },
    { type: "did", what: "order", op: "at_least", count: 0 }, // everyone
    { type: "did", what: "order", op: "at_least", count: 1, where: [{ property: "url", op: "is", value: "x" }] }, // orders have none
    { type: "did", what: "order", op: "at_least", count: 1, where: [{ property: "total", op: "at_least", value: "lots" }] },
    { type: "did", what: "order", op: "at_least", count: 1, where: Array(4).fill({ property: "total", op: "at_least", value: "1" }) },
    { type: "place", part: "country", op: "is", value: "Serbia" },
    { type: "place", part: "planet", op: "is", value: "Mars" },
    { type: "consent", channel: "fax", op: "has" },
    { type: "signup_form", op: "has", form: "1 or 1=1" },
    { type: "category", op: "has", category: " " },
    { type: "average_order", op: "at_least", amount: -1 },
    { type: "segment", op: "in", segment: uuid }, // a name, so that it can be read
    { type: "segment", op: "in", segment: "x", name: "X" },
    { type: "engagement", op: "at_least", score: 101 },
    { type: "moved_group", to: "rich", days: 30 },
  ];
  for (const c of bad) expect(() => parseFilter({ version: 1, match: "all", conditions: [c] }), JSON.stringify(c)).toThrow();
});
