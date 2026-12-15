// The customer page: who gets in and what they may see; and wish lists, on the shop's site and in flows.
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { contacts, flowRuns, flows, hubCodes, products, shops, siteEvents, visitors, wishlistItems } from "@/db/schema";
import { GET as openAccount } from "@/app/a/[token]/route";
import { POST as wish } from "@/app/api/site/wishlist/route";
import { signToken } from "@/lib/crypto";
import { deleteContact } from "@/lib/contacts/service";
import { addSuppression } from "@/lib/contacts/suppression";
import { askForCode, deliverCodes, useCode } from "@/lib/hub/codes";
import { accountUrl, hiddenEmail, openLink, readAccountLink, readSession, sessionCookie, signedIn } from "@/lib/hub/session";
import { saveHubSettings } from "@/lib/hub/settings";
import { addWishes, mostWished, removeWishes, wishedIds } from "@/lib/hub/wishlist";
import { hubPage, orderSays } from "@/lib/hub/page";
import { parseBlocks } from "@/lib/email/blocks";
import { filterToSql } from "@/lib/contacts/filter";
import { parseFilter } from "@/lib/contacts/filter-schema";
import { addTopic } from "@/lib/contacts/topics";
import { createCampaign, updateCampaign, type Campaign } from "@/lib/campaigns/service";
import { preflight } from "@/lib/campaigns/preflight";
import { runCampaign, startCampaign } from "@/lib/campaigns/send";
import { advanceFlows, enterTimedFlows } from "@/lib/flows/engine";
import { makeReadyFlow } from "@/lib/flows/library";
import { createFlow, updateFlow } from "@/lib/flows/service";
import { describeTrigger, type Trigger } from "@/lib/flows/types";
import { createKey } from "@/lib/mcp/keys";
import { resetRateLimit } from "@/lib/mcp/rate-limit";
import { call as ask, connect } from "./helpers/mcp";
import { saveProvider } from "@/lib/providers";
import { stopBoss } from "@/lib/queue";
import { storeOrder, storeProduct } from "@/lib/shop/sync";
import { identify, identifyByToken, identifyToken } from "@/lib/site/events";
import { resetSiteLimits } from "@/lib/site/limit";
import { addSite } from "@/lib/site/sites";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { startFakeSmtp } from "./helpers/smtp";
import { wooOrder, wooProduct } from "./helpers/woo";

const DAY = 86_400_000;
afterAll(stopBoss);
const product = async (n: number, more: Record<string, unknown> = {}) => {
  await storeProduct(wooProduct(n, { stock_status: "instock", ...more }));
  return (await db.select().from(products).where(eq(products.externalId, String(n))))[0];
};

describe("getting in", () => {
  beforeEach(async () => {
    await resetDb();
    await saveHubSettings({ on: true });
  });

  it("a link from an email names one person, for a week, and is good for nothing else", async () => {
    const c = await makeContact();
    const token = accountUrl("https://x.example", c.id).split("/a/")[1];
    expect(readAccountLink(token)).toBe(c.id);
    expect(readAccountLink(token, Date.now() + 8 * DAY)).toBeNull();
    expect(readAccountLink(`${token}x`)).toBeNull();
    expect(readAccountLink(signToken({ k: "v", s: c.id, l: Date.now().toString(36) }))).toBeNull();
    expect(readSession(token)).toBeNull(); // not a cookie
    expect(readAccountLink(sessionCookie({ contactId: c.id, level: "code" }))).toBeNull();
    expect(await openLink(token, undefined)).toEqual({ contactId: c.id, level: "link" });
  });
  it("someone who signed in with a code stays who they are when they open a link", async () => {
    const [a, b] = [await makeContact(), await makeContact()];
    const mine = sessionCookie({ contactId: a.id, level: "code" });
    for (const who of [a, b]) expect(await openLink(accountUrl("", who.id).split("/a/")[1], mine)).toBeNull();
    expect(await openLink(accountUrl("", b.id).split("/a/")[1], sessionCookie({ contactId: a.id, level: "link" }))).toMatchObject({ contactId: b.id });
  });
  it("the session ends after 30 days, with the contact, and when the owner turns the page off", async () => {
    const c = await makeContact();
    expect(readSession(sessionCookie({ contactId: c.id, level: "code" }, Date.now() - 31 * DAY))).toBeNull();
    expect(readSession(signToken({ k: "h", s: c.id, l: `owner.${Date.now().toString(36)}` }))).toBeNull();
    const cookie = sessionCookie({ contactId: c.id, level: "code" });
    expect(await signedIn(cookie)).toMatchObject({ contactId: c.id, level: "code", email: c.email });
    await saveHubSettings({ on: false });
    expect(await signedIn(cookie)).toBeNull();
    await saveHubSettings({ on: true });
    await deleteContact(c.id);
    expect(await signedIn(cookie)).toBeNull();
  });
  it("hides the middle of an address", () => {
    expect(["anna@example.com", "a@example.com", "ab@example.com"].map(hiddenEmail)).toEqual(["an…@example.com", "…@example.com", "a…@example.com"]);
  });
});

describe("a code by email", () => {
  let smtp: Awaited<ReturnType<typeof startFakeSmtp>>;
  beforeEach(async () => {
    await resetDb();
    await saveHubSettings({ on: true });
    smtp = await startFakeSmtp();
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Tea Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
  });
  afterEach(() => smtp.stop());
  const lastCode = () => /^(\d{6}) is your code for Tea Shop$/.exec(smtp.messages.at(-1)!.subject)![1];

  it("opens the page once", async () => {
    const c = await makeContact({ email: "ana@example.com" });
    expect(await askForCode(" Ana@Example.com ")).toEqual({ ok: true });
    expect(await deliverCodes()).toBe(1);
    expect(smtp.messages[0].to).toBe("ana@example.com");
    const code = lastCode();
    expect((await db.select().from(hubCodes))[0].code).not.toContain(code);
    expect(await useCode("ana@example.com", `${code.slice(0, 3)} ${code.slice(3)}`)).toEqual({ ok: true, contactId: c.id });
    expect((await useCode("ana@example.com", code)).ok).toBe(false);
  });
  it("says the same for a stranger, and sends nothing", async () => {
    expect(await askForCode("nobody@example.com")).toEqual({ ok: true });
    expect(await deliverCodes()).toBe(0);
    expect(smtp.messages).toHaveLength(0);
    expect((await askForCode("nonsense")).ok).toBe(false);
  });
  it("goes to someone who unsubscribed, not to an address that does not work", async () => {
    await makeContact({ email: "gone@example.com" });
    await makeContact({ email: "dead@example.com" });
    await db.update(contacts).set({ status: "unsubscribed" }).where(eq(contacts.email, "gone@example.com"));
    await addSuppression("gone@example.com", "unsubscribed");
    await addSuppression("dead@example.com", "bounced");
    await askForCode("gone@example.com");
    await askForCode("dead@example.com");
    await deliverCodes();
    expect(smtp.messages.map((x) => x.to)).toEqual(["gone@example.com"]);
  });
  it("gives five tries, ten minutes, and only to the newest code", async () => {
    const c = await makeContact({ email: "ana@example.com" });
    const ask = async () => {
      await askForCode("ana@example.com");
      await deliverCodes();
      return lastCode();
    };
    const first = await ask();
    const second = await ask();
    if (first !== second) expect((await useCode(c.email, first)).ok).toBe(false);
    const wrong = second === "000000" ? "000001" : "000000";
    const guesses = await Promise.all(Array.from({ length: 12 }, () => useCode(c.email, wrong)));
    expect(guesses.every((g) => !g.ok)).toBe(true);
    expect((await useCode(c.email, second)).ok).toBe(false); // no tries left
    const third = await ask();
    await db.update(hubCodes).set({ sentAt: new Date(Date.now() - 11 * 60_000) });
    expect((await useCode(c.email, third)).ok).toBe(false);
    // Three in a quarter of an hour; the answer does not say so.
    expect(await askForCode(c.email)).toEqual({ ok: true });
    expect(await db.$count(hubCodes)).toBe(3);
  });
  it("tries again when the mail server has a bad moment, with a fresh code", async () => {
    const c = await makeContact({ email: "ana@example.com" });
    await smtp.stop();
    smtp = await startFakeSmtp({ failNext: 1 });
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Tea Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
    await askForCode(c.email);
    expect(await deliverCodes()).toBe(0);
    expect(await deliverCodes()).toBe(1);
    expect((await useCode(c.email, lastCode())).ok).toBe(true);
  });
  it("sends nothing while the page is off", async () => {
    await makeContact({ email: "ana@example.com" });
    await saveHubSettings({ on: false });
    expect((await askForCode("ana@example.com")).ok).toBe(false);
  });
});

describe("the wish list on the shop's site", () => {
  const call = async (body: object) => {
    const r = await wish(new Request("https://mill.example/api/site/wishlist", { method: "POST", body: JSON.stringify({ url: "https://shop.example/tea", ...body }) }));
    return { status: r.status, body: await r.json() };
  };
  beforeEach(async () => {
    await resetDb();
    resetSiteLimits();
    await saveHubSettings({ on: true });
    await addSite("shop.example");
  });

  it("keeps a browser's list, and says which products the shop sells", async () => {
    const [tea, mug] = [await product(1), await product(2)];
    const v = randomUUID();
    const first = await call({ v, ask: [{ id: "2" }, { id: "99" }, { url: tea.url }], add: [tea.id] });
    expect(first.body).toEqual({ on: true, known: [mug.id, null, tea.id], items: [tea.id] });
    expect((await call({ v, add: [tea.id, mug.id, randomUUID(), "x"] })).body.items).toHaveLength(2);
    expect((await call({ v, remove: [tea.id] })).body.items).toEqual([mug.id]);
  });
  it("keeps nothing without consent, and nothing from other sites or while it is off", async () => {
    const tea = await product(1);
    expect((await call({ ask: [{ id: "1" }], add: [tea.id] })).body).toEqual({ on: true, known: [tea.id], items: null });
    expect((await call({ v: randomUUID(), url: "https://other.example/", add: [tea.id] })).body).toEqual({ on: false });
    await saveHubSettings({ on: false });
    expect((await call({ v: randomUUID(), add: [tea.id] })).body).toEqual({ on: false });
    expect([await db.$count(wishlistItems), await db.$count(visitors)]).toEqual([0, 0]);
    expect((await call({ v: "nonsense", ask: "x", add: 5 })).body).toEqual({ on: false });
  });
  it("becomes the person's when they sign up, and keeps the day a thing was put there", async () => {
    const [tea, mug] = [await product(1), await product(2)];
    const c = await makeContact();
    const v = randomUUID();
    await addWishes({ contactId: c.id }, [tea.id]);
    await call({ v, add: [tea.id, mug.id] });
    await identify(v, c.id);
    expect((await wishedIds({ contactId: c.id })).sort()).toEqual([tea.id, mug.id].sort());
    expect(await db.$count(wishlistItems)).toBe(2);
    expect((await call({ v, remove: [mug.id] })).body.items).toEqual([tea.id]);
  });
  it("a link from an email does not take over what was there before", async () => {
    const tea = await product(1);
    const c = await makeContact();
    const v = randomUUID();
    await call({ v, add: [tea.id] });
    await identifyByToken(v, identifyToken(c.id));
    expect(await wishedIds({ contactId: c.id })).toEqual([]);
  });
  it("counts what people wait for, and goes when the contact goes", async () => {
    const [tea, mug] = [await product(1), await product(2)];
    const [a, b] = [await makeContact(), await makeContact()];
    await addWishes({ contactId: a.id }, [tea.id, mug.id]);
    await addWishes({ contactId: b.id }, [tea.id]);
    await call({ v: randomUUID(), add: [tea.id] });
    expect((await mostWished()).map((p) => [p.productId, p.people, p.contacts])).toEqual([["1", 3, 2], ["2", 1, 1]]);
    await deleteContact(a.id);
    expect((await mostWished()).map((p) => p.people)).toEqual([2]);
  });
});

describe("how many are left", () => {
  beforeEach(resetDb);
  it("is kept from the shop, with when it last changed", async () => {
    expect(await product(1, { stock_quantity: 9 })).toMatchObject({ stock: 9, stockAt: null });
    expect(await product(1, { stock_quantity: 9 })).toMatchObject({ stock: 9, stockAt: null });
    expect((await product(1, { stock_quantity: 3 })).stockAt).not.toBeNull();
    expect(await product(2, { stock_quantity: 3, backorders_allowed: true })).toMatchObject({ stock: null });
    expect(await product(2, { stock_quantity: null })).toMatchObject({ stock: null });
  });
});

const HOUR = 3600_000;
const ago = (ms: number) => new Date(Date.now() - ms);
const ordered = (n: number, email: string, items: number[], at = new Date(), more: object = {}) =>
  storeOrder(wooOrder(n, email, { date_created_gmt: at.toISOString().slice(0, 19), line_items: items.map((i) => ({ product_id: i, name: `Tea ${i}`, sku: `tea-${i}`, quantity: 1, total: "12.50" })), ...more }));

describe("the page", () => {
  beforeEach(async () => {
    await resetDb();
    await saveHubSettings({ on: true });
  });
  const open = async (contactId: string, level: "link" | "code") => hubPage((await signedIn(sessionCookie({ contactId, level })))!, "en");

  it("shows orders and what was looked at only after a code", async () => {
    const [tea] = [await product(1), await product(2)];
    const [ana, other] = [await makeContact({ email: "ana@example.com" }), await makeContact({ email: "other@example.com" })];
    await ordered(1, ana.email, [1, 2], ago(HOUR));
    await ordered(2, other.email, [1]);
    await addWishes({ contactId: ana.id }, [tea.id]);
    const [v] = await db.insert(visitors).values({ id: randomUUID(), contactId: ana.id }).returning();
    await db.insert(siteEvents).values({ visitorId: v.id, contactId: ana.id, kind: "product_view", url: "https://shop.example/x", product: { id: "2", name: "Tea 2" } });
    const light = await open(ana.id, "link");
    expect(light).toMatchObject({ orders: null, viewed: null, wishes: [{ id: tea.id }] });
    expect(JSON.stringify(light)).not.toContain("ana@example.com");
    const full = await open(ana.id, "code");
    expect(full.orders!.map((o) => [o.number, o.lines.length])).toEqual([["1001", 2]]);
    expect(full.orders![0].reviewUrl).toContain("/r/");
    expect(full.viewed!.map((p) => p.externalId)).toEqual(["2"]);
  });
  it("says in plain words where an order is, and leaves out what was never ordered", async () => {
    const ana = await makeContact({ email: "ana@example.com" });
    await ordered(1, ana.email, [1]);
    await ordered(2, ana.email, [1], new Date(), { status: "failed" });
    expect((await open(ana.id, "code")).orders!.map((o) => o.number)).toEqual(["1001"]);
    expect([orderSays("processing", "none"), orderSays("completed", "shipped"), orderSays("processing", "delivered"), orderSays("cancelled", "shipped"), orderSays("on-hold", null), orderSays("wc-own", null)]).toEqual(["We are preparing it", "On its way", "Delivered", "Order cancelled", "Waiting for payment", ""]);
  });
  it("shows the price before, what sold out, and not what the shop withdrew", async () => {
    await product(1, { price: "20.00" });
    const cheaper = await product(1, { price: "15.00" });
    const gone = await product(2, { stock_status: "outofstock" });
    const hidden = await product(3, { status: "draft" });
    const c = await makeContact();
    await db.insert(wishlistItems).values([cheaper, gone, hidden].map((p) => ({ productId: p.id, contactId: c.id })));
    const { wishes } = await open(c.id, "link");
    expect(wishes.find((w) => w.id === cheaper.id)).toMatchObject({ price: "€15.00", was: "€20.00", soldOut: false });
    expect(wishes.find((w) => w.id === gone.id)).toMatchObject({ was: "", soldOut: true });
    expect(wishes).toHaveLength(2);
  });
  it("offers topics only to someone who is subscribed", async () => {
    await addTopic({ name: "Offers" });
    const c = await makeContact();
    expect((await open(c.id, "link")).topics).toHaveLength(1);
    await db.update(contacts).set({ status: "unsubscribed" }).where(eq(contacts.id, c.id));
    expect(await open(c.id, "link")).toMatchObject({ topics: [], subscribed: false });
  });
});

describe("the link in emails", () => {
  let smtp: Awaited<ReturnType<typeof startFakeSmtp>>;
  beforeEach(async () => {
    await resetDb();
    await saveHubSettings({ on: true });
    smtp = await startFakeSmtp();
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Tea Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
  });
  afterEach(() => smtp.stop());
  const campaign = async (blocks: object[]): Promise<Campaign> => updateCampaign((await createCampaign("News")).id, { subject: "News", blocks: parseBlocks(blocks) });
  const go = async (c: Campaign) => {
    expect((await startCampaign(c.id)).ok).toBe(true);
    await runCampaign(c.id, { sleep: async () => {} });
    return String(smtp.messages.at(-1)!.html);
  };
  const button = { id: "b", type: "button", label: "Your page", href: "{{account_url}}" };

  it("is each person's own", async () => {
    const c = await makeContact();
    const made = await campaign([button]);
    expect((await preflight(made)).map((f) => f.id)).not.toContain("account");
    const token = /\/a\/([\w.-]+)"/.exec(await go(made))![1];
    expect(readAccountLink(token)).toBe(c.id);
  });
  it("is left out, with a warning, while the page is off", async () => {
    await saveHubSettings({ on: false });
    await makeContact();
    const made = await campaign([{ id: "t", type: "text", text: "Hello" }, button]);
    expect((await preflight(made)).map((f) => f.id)).toContain("account");
    expect(await go(made)).not.toContain("Your page");
  });
  it("an address outside the app's own is refused", async () => {
    const r = await openAccount(new Request("https://mill.example/a/nonsense"), { params: Promise.resolve({ token: "nonsense" }) }).catch((e) => e);
    expect(r instanceof Error || r.headers.get("location") === "/account?old=1").toBe(true);
  });
});

describe("flows from the wish list", () => {
  beforeEach(resetDb);
  const live = async (trigger: Trigger) => {
    const f = await createFlow({ name: "Wish", trigger });
    await updateFlow(f.id, { steps: [{ type: "wait", amount: 1, unit: "days" }, { type: "sms", text: "{{product}}" }] });
    await db.update(flows).set({ status: "live" }).where(eq(flows.id, f.id));
    return f.id;
  };
  const wished = async (contactId: string, p: { id: string }, at: Date) => (await db.insert(wishlistItems).values({ contactId, productId: p.id, createdAt: at }).returning())[0];
  const runs = async () => (await db.select().from(flowRuns)).map((r) => [r.contactId, r.entryKey, r.status, r.reason]);

  it("starts once about the newest thing, when it has been there for some days", async () => {
    const [tea, mug, pot] = [await product(1), await product(2), await product(3)];
    const c = await makeContact();
    await live({ type: "wishlist", days: 3 });
    await wished(c.id, tea, ago(3 * DAY + 2 * HOUR));
    const newest = await wished(c.id, mug, ago(3 * DAY + HOUR));
    await wished(c.id, pot, ago(DAY));
    expect(await enterTimedFlows()).toBe(1);
    expect(await runs()).toEqual([[c.id, `wish:${newest.id}`, "waiting", null]]);
    // The other things were on the list then too: no email for each of them.
    await db.update(flowRuns).set({ status: "done" });
    expect(await enterTimedFlows(new Date(Date.now() + 4 * DAY))).toBe(0);
    await wished(c.id, await product(4), new Date(Date.now() + HOUR));
    expect(await enterTimedFlows(new Date(Date.now() + 3 * DAY + 2 * HOUR))).toBe(1);
  });
  it("not for what was bought, sold out or put there long ago, nor for browsers nobody knows", async () => {
    const [tea, gone, old] = [await product(1), await product(2, { stock_status: "outofstock" }), await product(3)];
    const c = await makeContact();
    await live({ type: "wishlist", days: 3 });
    await wished(c.id, tea, ago(4 * DAY));
    await ordered(1, c.email, [1], ago(DAY));
    await wished(c.id, gone, ago(4 * DAY));
    await wished(c.id, old, ago(30 * DAY));
    const [v] = await db.insert(visitors).values({ id: randomUUID() }).returning();
    await db.insert(wishlistItems).values({ visitorId: v.id, productId: old.id, createdAt: ago(4 * DAY) });
    expect(await enterTimedFlows()).toBe(0);
  });
  it("stops when the person buys it or takes it off the list", async () => {
    const tea = await product(1);
    const [buys, drops] = [await makeContact(), await makeContact()];
    await live({ type: "wishlist", days: 3 });
    for (const c of [buys, drops]) await wished(c.id, tea, ago(3 * DAY + HOUR));
    expect(await enterTimedFlows()).toBe(2);
    await advanceFlows();
    await ordered(1, buys.email, [1]);
    await removeWishes({ contactId: drops.id }, [tea.id]);
    await advanceFlows(new Date(Date.now() + 2 * DAY));
    expect((await runs()).map((r) => [r[0], r[2], r[3]]).sort()).toEqual([[buys.id, "left", "Ordered."], [drops.id, "left", "Took it off the wish list."]].sort());
  });
  it("one person waiting in the flow does not keep the others out, nor does one who was in it, with a rule for how often", async () => {
    await product(1, { stock_quantity: 20 });
    const tea = await product(1, { stock_quantity: 2 });
    const later = new Date(Date.now() + 60_000);
    const people = [await makeContact(), await makeContact(), await makeContact()];
    const days = await live({ type: "wishlist", days: 3 });
    const low = await live({ type: "wishlist_low", left: 3 });
    for (const id of [days, low]) await db.update(flows).set({ rules: { again: { mode: "days", days: 30 } } }).where(eq(flows.id, id));
    await wished(people[0].id, tea, ago(3 * DAY + HOUR));
    expect(await enterTimedFlows(later)).toBe(2);
    await wished(people[1].id, tea, ago(3 * DAY + HOUR));
    expect(await enterTimedFlows(later)).toBe(2);
    await db.update(flowRuns).set({ status: "done" });
    await wished(people[2].id, tea, ago(3 * DAY + HOUR));
    expect(await enterTimedFlows(later)).toBe(2);
  });
  it("says when something is almost sold out", async () => {
    await product(1, { stock_quantity: 20 });
    const c = await makeContact();
    await live({ type: "wishlist_low", left: 3 });
    const item = await wished(c.id, await product(1, { stock_quantity: 4 }), ago(40 * DAY));
    expect(await enterTimedFlows()).toBe(0);
    await product(1, { stock_quantity: 3 });
    const later = new Date(Date.now() + 60_000);
    expect(await enterTimedFlows(later)).toBe(1);
    expect(await runs()).toEqual([[c.id, `wishlow:${item.id}`, "waiting", null]]);
    await db.update(flowRuns).set({ status: "done" });
    await product(1, { stock_quantity: 2 });
    expect(await enterTimedFlows(later)).toBe(0);
  });
  it("not about a number that has stood there for long, or none left", async () => {
    const c = await makeContact();
    await live({ type: "wishlist_low", left: 3 });
    await wished(c.id, await product(1, { stock_quantity: 2 }), ago(DAY)); // as it came with the first copy
    await product(2, { stock_quantity: 2 });
    await wished(c.id, await product(2, { stock_quantity: 0, stock_status: "outofstock" }), ago(DAY));
    expect(await enterTimedFlows(new Date(Date.now() + 60_000))).toBe(0);
  });
  it("a price drop also reaches those who only wished for it", async () => {
    await product(1, { price: "20.00" });
    const [c, after] = [await makeContact(), await makeContact()];
    await live({ type: "price_drop", percent: 10 });
    const tea = await product(1, { price: "20.00" });
    await wished(c.id, tea, ago(100 * DAY));
    await product(1, { price: "15.00" });
    await wished(after.id, tea, new Date(Date.now() + 1000));
    expect(await enterTimedFlows(new Date(Date.now() + 60_000))).toBe(1);
    expect((await runs())[0][0]).toBe(c.id);
  });
  it("comes ready-made, and says what starts it", async () => {
    await db.insert(shops).values({ url: "https://shop.example.com", consumerKey: "ck", secret: "x", currency: "EUR" });
    for (const id of ["wishlist", "wishlist_low"]) expect((await makeReadyFlow(id)).trigger.type).toBe(id);
    expect(describeTrigger({ type: "wishlist", days: 3 })).toBe("When something is on someone's wish list for 3 days and they have not bought it");
  });
});

describe("filters and agents", () => {
  beforeEach(async () => {
    await resetDb();
    resetRateLimit();
  });
  it("finds people by what is on their list", async () => {
    const [tea, mug] = [await product(1), await product(2)];
    const [a, b] = [await makeContact(), await makeContact()];
    await makeContact();
    await addWishes({ contactId: a.id }, [tea.id, mug.id]);
    await addWishes({ contactId: b.id }, [mug.id]);
    const find = async (f: object) => (await db.select({ id: contacts.id }).from(contacts).where(await filterToSql(parseFilter({ version: 1, match: "all", conditions: [{ type: "did", what: "wishlist", op: "at_least", count: 1, ...f }] })))).map((r) => r.id);
    expect((await find({})).sort()).toEqual([a.id, b.id].sort());
    expect(await find({ where: [{ property: "product", op: "is", value: tea.name }] })).toEqual([a.id]);
    expect(await find({ count: 2 })).toEqual([a.id]);
  });
  it("agents read the lists", async () => {
    const tea = await product(1);
    const a = await makeContact();
    await addWishes({ contactId: a.id }, [tea.id]);
    const client = await connect((await createKey({ name: "Agent", access: "read" })).secret);
    expect((await ask(client, "list_wishlists")).data).toMatchObject({ lists: 1, contacts: 1, products: [{ product_id: "1", people: 1 }] });
    expect((await ask(client, "get_contact", { id: a.id })).data.wish_list).toEqual([expect.objectContaining({ product_id: "1" })]);
    await client.close();
  });
});
