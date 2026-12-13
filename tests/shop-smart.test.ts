// Shop-smart emails: products chosen per person, blocks for some people, back in stock, price drops, phone numbers in forms.
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { contacts, flowRuns, links, products, sends, siteEvents, stockAlerts, visitors } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { startFakeSmtp } from "./helpers/smtp";
import { wooOrder, wooProduct } from "./helpers/woo";
import { saveProvider } from "@/lib/providers";
import { setTags } from "@/lib/contacts/service";
import { createFlow, getFlow, setFlowStatus, updateFlow, type StepInput } from "@/lib/flows/service";
import { advanceFlows, enterTimedFlows } from "@/lib/flows/engine";
import { allSteps, type Trigger } from "@/lib/flows/types";
import { campaignHtml, createCampaign, updateCampaign } from "@/lib/campaigns/service";
import { runCampaign, startCampaign } from "@/lib/campaigns/send";
import * as personalLib from "@/lib/email/personal";
import { describePersonal } from "@/lib/email/personal";
import { parseBlocks } from "@/lib/email/blocks";
import { computeProductPairs, productFinder } from "@/lib/shop/personal";
import { storeOrder, storeProduct } from "@/lib/shop/sync";
import { addSite } from "@/lib/site/sites";
import { createForm, setFormStatus, updateForm } from "@/lib/site/forms";
import { INVALID_PHONE, subscribe } from "@/lib/site/subscribe";
import { recordEvent } from "@/lib/site/events";
import { stopBoss } from "@/lib/queue";

const MIN = 60_000;
const HOUR = 60 * MIN;
const ago = (ms: number) => new Date(Date.now() - ms);
const page = (n: number) => `https://shop.example.com/tea-${n}`;
const ordered = (n: number, email: string, items: number[], at = new Date()) =>
  storeOrder(wooOrder(n, email, { date_created_gmt: at.toISOString().slice(0, 19), line_items: items.map((i) => ({ product_id: i, name: `Tea ${i}`, sku: `tea-${i}`, quantity: 1, total: "12.50" })) }));

async function did(contactId: string, kind: "add_to_cart" | "remove_from_cart" | "product_view", n: number, at: Date, named: "sku" | "id" | "url" = "sku") {
  const [v] = await db.insert(visitors).values({ id: randomUUID(), contactId }).returning();
  await db.insert(siteEvents).values({ visitorId: v.id, contactId, kind, url: page(n), product: named === "url" ? { name: "x", url: `${page(n)}/` } : { id: named === "sku" ? `tea-${n}` : String(n), name: `Tea ${n}` }, createdAt: at });
}

describe("shop-smart emails", () => {
  let smtp: Awaited<ReturnType<typeof startFakeSmtp>>;
  beforeEach(async () => {
    await resetDb();
    smtp = await startFakeSmtp();
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Tea Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
    for (let i = 1; i <= 6; i++) await storeProduct(wooProduct(i, { stock_status: "instock" }));
  });
  afterEach(() => smtp.stop());
  afterAll(stopBoss);

  const htmlTo = (email: string) => smtp.messages.filter((m) => m.to === email).map((m) => String(m.html));
  const teas = (html: string) => [...new Set([...html.matchAll(/Tea (\d)/g)].map((m) => Number(m[1])))];
  async function send(blocks: unknown[], subject = "News") {
    const c = await createCampaign("News");
    await updateCampaign(c.id, { subject, blocks: parseBlocks(blocks) });
    expect((await startCampaign(c.id)).ok).toBe(true);
    await runCampaign(c.id, { sleep: async () => {} });
    return c.id;
  }
  async function live(trigger: Trigger, blocks: unknown[], subject = "{{product|Nothing}} for you", before: StepInput[] = []) {
    const f = await updateFlow((await createFlow({ name: "Flow", trigger })).id, { steps: [...before, { type: "email" }] });
    const email = allSteps(f.steps).find((s) => s.type === "email")! as { campaignId: string };
    await updateCampaign(email.campaignId, { subject, blocks: parseBlocks(blocks) });
    expect(await setFlowStatus(f.id, "live")).toEqual({ ok: true });
    return { id: f.id, deliver: () => runCampaign(email.campaignId, { sleep: async () => {} }) };
  }
  const CART = { id: "c", type: "products", source: "cart", max: 4 };

  it("an abandoned-cart email shows what this person left behind, and its clicks are tracked", async () => {
    const a = await makeContact({ email: "a@example.com" });
    const b = await makeContact({ email: "b@example.com" });
    const flow = await live({ type: "cart_abandoned", hours: 2 }, [{ id: "t", type: "text", text: "Still thinking?" }, CART]);
    await did(a.id, "add_to_cart", 1, ago(4 * HOUR));
    await did(a.id, "add_to_cart", 2, ago(3 * HOUR), "id");
    await did(a.id, "add_to_cart", 3, ago(3 * HOUR), "url");
    await did(a.id, "remove_from_cart", 1, ago(3 * HOUR));
    await did(b.id, "add_to_cart", 4, ago(3 * HOUR));
    expect(await enterTimedFlows()).toBe(2);
    await advanceFlows();
    await flow.deliver();
    expect(teas(htmlTo("a@example.com")[0]).sort()).toEqual([2, 3]);
    expect(teas(htmlTo("b@example.com")[0])).toEqual([4]);
    expect(htmlTo("b@example.com")[0]).toContain("€12.50");
    expect(smtp.messages.find((m) => m.to === "b@example.com")!.subject).toBe("Tea 4 for you");
    // The product's page is a tracked link like any other.
    expect((await db.select().from(links)).map((l) => l.url).sort()).toEqual([page(2), page(3), page(4)]);
    expect(htmlTo("b@example.com")[0]).not.toContain(`href="${page(4)}"`);
  });

  it("{{product_url}} works as a link in every kind of block, and its clicks are tracked", async () => {
    const tag = "{{product_url}}";
    const own = "{{ product_url | https://shop.example.com/all?a=1&b=2 }}";
    const BLOCKS = [
      { id: "b", type: "button", label: "Look again", href: tag },
      { id: "t", type: "text", text: "See it", html: `<p><a href="${tag}">See it</a></p>` },
      { id: "h", type: "html", html: `<p><a href="${own}">Here</a></p>` },
      { id: "i", type: "image", src: "https://shop.example.com/a.png", alt: "", href: own },
    ];
    const [a] = [await makeContact({ email: "a@example.com" }), await makeContact({ email: "b@example.com" })];
    await did(a.id, "add_to_cart", 1, ago(3 * HOUR));
    await send(BLOCKS);
    expect((await db.select().from(links)).map((l) => l.url).sort()).toEqual(["https://shop.example.com/all?a=1&amp;b=2", page(1)]);
    expect(htmlTo("a@example.com")[0].match(/\/t\/c\//g)).toHaveLength(4);
    // Nothing in the cart: the link after the bar is used, where there is one.
    expect(htmlTo("b@example.com")[0].match(/\/t\/c\//g)).toHaveLength(2);
    for (const m of smtp.messages) expect(String(m.html)).not.toContain("product_url");
    for (const bad of ["{{product_url|javascript:alert(1)}}", "{{email}}", `${tag}x`]) expect(() => parseBlocks([{ id: "b", type: "button", label: "x", href: bad }])).toThrow();
    expect(JSON.stringify(parseBlocks([{ id: "h", type: "html", html: '<a href="{{product_url|javascript:alert(1)}}">x</a>' }]))).not.toContain("javascript");
  });

  it("an emptied cart starts nothing, and ends a reminder that was waiting", async () => {
    const [a, b] = [await makeContact({ email: "a@example.com" }), await makeContact({ email: "b@example.com" })];
    await live({ type: "cart_abandoned", hours: 2 }, [CART], "Hi", [{ type: "wait", amount: 1, unit: "days" }]);
    await did(a.id, "add_to_cart", 1, ago(4 * HOUR));
    await did(a.id, "remove_from_cart", 1, ago(3 * HOUR));
    await did(b.id, "add_to_cart", 1, ago(4 * HOUR));
    await did(b.id, "add_to_cart", 2, ago(4 * HOUR));
    await did(b.id, "remove_from_cart", 1, ago(3 * HOUR));
    expect(await enterTimedFlows()).toBe(1);
    await advanceFlows();
    await did(b.id, "remove_from_cart", 2, ago(0));
    await advanceFlows(new Date(Date.now() + 25 * HOUR));
    expect(await db.select().from(flowRuns)).toMatchObject([{ contactId: b.id, status: "left", reason: "Took everything out of the cart." }]);
  });

  it("an email that cannot be put together waits for another try and holds up nobody else", async () => {
    const a = await makeContact({ email: "a@example.com" });
    await makeContact({ email: "b@example.com" });
    await did(a.id, "add_to_cart", 1, ago(HOUR));
    const spy = vi.spyOn(personalLib, "blocksFor").mockRejectedValueOnce(new Error("database hiccup"));
    const id = await send([{ id: "t", type: "text", text: "Hello" }, CART]);
    spy.mockRestore();
    expect(smtp.messages).toHaveLength(1);
    const rows = await db.select().from(sends).where(eq(sends.campaignId, id));
    expect(rows.map((r) => [r.status, r.attempts]).sort()).toEqual([["queued", 1], ["sent", 0]]);
    expect(rows.find((r) => r.status === "queued")!.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());
  });

  it("someone who orders while waiting in a cart flow leaves it", async () => {
    const a = await makeContact({ email: "a@example.com" });
    await live({ type: "cart_abandoned", hours: 2 }, [CART], "Hi", [{ type: "wait", amount: 1, unit: "days" }]);
    await did(a.id, "add_to_cart", 1, ago(3 * HOUR));
    await enterTimedFlows();
    await advanceFlows();
    await ordered(1, "a@example.com", [1]);
    await advanceFlows(new Date(Date.now() + 25 * HOUR));
    expect((await db.select().from(flowRuns))[0]).toMatchObject({ status: "left", reason: "Ordered." });
    expect(smtp.messages).toHaveLength(0);
  });

  it("picks come from what the same people buy, without what the person has, what is sold out, or repeats", async () => {
    for (const [i, who] of ["x", "y", "z"].entries()) {
      await makeContact({ email: `${who}@example.com` });
      await ordered(10 + i, `${who}@example.com`, i < 2 ? [1, 2, 3] : [1, 3, 5]);
    }
    const a = await makeContact({ email: "a@example.com" });
    await ordered(20, "a@example.com", [1]);
    expect(await computeProductPairs()).toBeGreaterThan(0);
    const f = productFinder();
    const who = { contactId: a.id, entryKey: "" };
    const names = async (max: number) => (await f.find("for_you", who, max)).map((p) => p.externalId);
    expect((await names(2)).sort()).toEqual(["2", "3"]);
    expect(await names(1)).toEqual(["3"]); // three people against two
    expect(await names(9)).not.toContain("1");
    expect(await names(9)).toHaveLength(5);
    await storeProduct(wooProduct(3, { stock_status: "outofstock" }));
    await storeProduct(wooProduct(2, { status: "draft" }));
    const again = (await productFinder().find("for_you", who, 9)).map((p) => p.externalId);
    expect(again).not.toContain("3");
    expect(again).not.toContain("2");
    // Two blocks in one email never show the same product.
    await send([{ id: "1", type: "products", source: "best_sellers", max: 2 }, { id: "2", type: "products", source: "newest", max: 9, perRow: 3 }]);
    const shown = [...htmlTo("a@example.com")[0].matchAll(/>Tea (\d)</g)].map((m) => m[1]);
    expect(new Set(shown).size).toBe(shown.length);
  });

  it("a block for some people reaches only them, and keeps the filter it was given", async () => {
    const vip = await makeContact({ email: "vip@example.com" });
    await makeContact({ email: "plain@example.com" });
    await setTags(vip.id, ["vip"]);
    const showTo = { name: "VIPs", filter: { version: 1, match: "all", conditions: [{ type: "tag", op: "has", tag: "vip" }] } };
    const blocks = [{ id: "t", type: "text", text: "Hello all" }, { id: "v", type: "text", text: "Secret sale", showTo }, { id: "k", type: "columns", columns: [[{ id: "kk", type: "text", text: "Left", showTo }], []] }];
    await send(blocks);
    expect(htmlTo("vip@example.com")[0]).toContain("Secret sale");
    expect(htmlTo("vip@example.com")[0]).toContain("Left");
    expect(htmlTo("plain@example.com")[0]).toContain("Hello all");
    expect(htmlTo("plain@example.com")[0]).not.toContain("Secret sale");
    expect(htmlTo("plain@example.com")[0]).not.toContain("Left");
    expect(describePersonal(parseBlocks(blocks))[0]).toBe('One text block goes only to “VIPs”. Subscribed people who match all of: has the tag "vip".');
    expect(() => parseBlocks([{ id: "v", type: "divider", showTo: { name: "x", filter: { version: 1, match: "all", conditions: [{ type: "drop table" }] } } }])).toThrow();
  });

  it("previews show real products, and stand-ins before a shop is connected", async () => {
    const c = { mode: "blocks" as const, html: "", previewText: "", blocks: parseBlocks([CART]) };
    expect(teas(await campaignHtml(c))).toHaveLength(4);
    expect(await campaignHtml(c, { blocks: "shared" })).not.toContain("Tea");
    await db.delete(products);
    expect(await campaignHtml(c)).toContain("Product 1");
  });

  describe("back in stock", () => {
    async function stockForm() {
      const f = await createForm({ name: "Back in stock", kind: "stock" });
      await updateForm(f.id, { confirm: false });
      await setFormStatus(f.id, "live");
      return f.id;
    }
    const BLOCKS = [{ id: "p", type: "products", source: "subject" }];

    it("writes once, when the product comes back after the person asked", async () => {
      const formId = await stockForm();
      const flow = await live({ type: "back_in_stock" }, BLOCKS, "{{product}} is back");
      await storeProduct(wooProduct(2, { stock_status: "outofstock" }));
      const product = { id: "tea-2", name: "Tea 2", url: page(2) };
      expect(await subscribe({ formId, email: "a@example.com", product })).toEqual({ ok: true });
      expect(await subscribe({ formId, email: "a@example.com", product })).toEqual({ ok: true });
      expect(await db.select().from(stockAlerts)).toHaveLength(1);
      expect(await enterTimedFlows()).toBe(0);
      await storeProduct(wooProduct(2, { stock_status: "instock" }));
      expect(await enterTimedFlows()).toBe(1);
      expect(await enterTimedFlows()).toBe(0);
      await advanceFlows();
      await flow.deliver();
      expect(smtp.messages.map((m) => m.subject)).toEqual(["Tea 2 is back"]);
      expect(teas(String(smtp.messages[0].html))).toEqual([2]);
      // Gone and back again later: they asked once.
      await storeProduct(wooProduct(2, { stock_status: "outofstock" }));
      await storeProduct(wooProduct(2, { stock_status: "instock" }));
      expect(await enterTimedFlows()).toBe(0);
    });

    it("a rule for how often counts each person apart", async () => {
      const formId = await stockForm();
      await live({ type: "back_in_stock" }, BLOCKS);
      await db.execute(sql`update flows set rules = '{"again":{"mode":"days","days":30}}'`);
      for (const email of ["a@example.com", "b@example.com"]) {
        await storeProduct(wooProduct(2, { stock_status: "outofstock" }));
        await subscribe({ formId, email, product: { id: "2" } });
        await storeProduct(wooProduct(2, { stock_status: "instock" }));
        expect(await enterTimedFlows()).toBe(1);
        await db.update(flowRuns).set({ status: "done" });
      }
    });

    it("takes a request up together with its flow run, so a crash in between cannot block the person's other requests", async () => {
      const formId = await stockForm();
      await live({ type: "back_in_stock" }, BLOCKS);
      for (const n of [2, 3]) {
        await storeProduct(wooProduct(n, { stock_status: "outofstock" }));
        await subscribe({ formId, email: "a@example.com", product: { id: String(n) } });
        await storeProduct(wooProduct(n, { stock_status: "instock" }));
      }
      await db.execute(sql`alter table stock_alerts add constraint no_mark check (notified_at is null)`);
      try {
        await expect(enterTimedFlows()).rejects.toThrow();
      } finally {
        await db.execute(sql`alter table stock_alerts drop constraint no_mark`);
      }
      expect(await db.select().from(flowRuns)).toHaveLength(0);
      for (let i = 0; i < 2; i++) {
        expect(await enterTimedFlows()).toBe(1);
        await db.update(flowRuns).set({ status: "done" });
      }
      expect(await enterTimedFlows()).toBe(0);
      expect((await db.select().from(stockAlerts)).every((x) => x.notifiedAt)).toBe(true);
    });

    it("says nothing when the product sold out again before the email", async () => {
      const formId = await stockForm();
      await live({ type: "back_in_stock" }, BLOCKS);
      await storeProduct(wooProduct(2, { stock_status: "outofstock" }));
      await subscribe({ formId, email: "a@example.com", product: { id: "2" } });
      await storeProduct(wooProduct(2, { stock_status: "instock" }));
      await enterTimedFlows();
      await storeProduct(wooProduct(2, { stock_status: "outofstock" }));
      await advanceFlows();
      expect((await db.select().from(flowRuns))[0]).toMatchObject({ status: "left", reason: "The product sold out again." });
    });

    it("says nothing when it sells out between the flow and the email", async () => {
      const formId = await stockForm();
      const flow = await live({ type: "back_in_stock" }, BLOCKS);
      await storeProduct(wooProduct(2, { stock_status: "outofstock" }));
      await subscribe({ formId, email: "a@example.com", product: { id: "2" } });
      await storeProduct(wooProduct(2, { stock_status: "instock" }));
      await enterTimedFlows();
      await advanceFlows();
      await storeProduct(wooProduct(2, { stock_status: "outofstock" }));
      await flow.deliver();
      expect(smtp.messages).toHaveLength(0);
      expect((await db.select().from(sends))[0]).toMatchObject({ status: "skipped", error: "The product can no longer be bought." });
    });

    it("a stranger can leave only a few requests on someone's address", async () => {
      const formId = await stockForm();
      const c = await makeContact({ email: "known@example.com" });
      for (let i = 1; i <= 6; i++) expect(await subscribe({ formId, email: "known@example.com", visitorId: randomUUID(), product: { id: String(i) } })).toEqual({ ok: true });
      expect(await db.select().from(stockAlerts)).toHaveLength(5);
      const own = randomUUID();
      await db.insert(visitors).values({ id: own, contactId: c.id });
      await subscribe({ formId, email: "known@example.com", visitorId: own, product: { id: "6" } });
      expect(await db.select().from(stockAlerts)).toHaveLength(6);
    });

    it("a shop that stops reporting stock changes nothing", async () => {
      await storeProduct(wooProduct(2, { stock_status: "outofstock" }));
      await storeProduct(wooProduct(2));
      const [p] = await db.select().from(products).where(eq(products.externalId, "2"));
      expect(p).toMatchObject({ inStock: false, restockedAt: null });
    });
  });

  it("a price drop reaches those who looked and did not buy, when it is big enough", async () => {
    const [looked, bought, never] = [await makeContact({ email: "looked@example.com" }), await makeContact({ email: "bought@example.com" }), await makeContact({ email: "never@example.com" })];
    const flow = await live({ type: "price_drop", percent: 10 }, [{ id: "p", type: "products", source: "subject" }], "{{product}} costs less");
    await did(looked.id, "product_view", 1, ago(48 * HOUR));
    await did(looked.id, "product_view", 2, ago(48 * HOUR));
    await did(bought.id, "product_view", 1, ago(48 * HOUR));
    await ordered(1, "bought@example.com", [1], ago(24 * HOUR));
    await storeProduct(wooProduct(1, { price: "12.00", stock_status: "instock" })); // 4%
    expect(await enterTimedFlows(new Date(Date.now() + MIN))).toBe(0);
    await storeProduct(wooProduct(1, { price: "9.00", stock_status: "instock" })); // 25%
    expect(await enterTimedFlows(new Date(Date.now() + MIN))).toBe(1);
    await advanceFlows();
    await flow.deliver();
    expect(smtp.messages.map((m) => [m.to, m.subject])).toEqual([["looked@example.com", "Tea 1 costs less"]]);
    expect(String(smtp.messages[0].html)).toContain("€9.00");
    // Another one right after: a person hears of drops at most once in three days.
    await storeProduct(wooProduct(2, { price: "5.00", stock_status: "instock" }));
    expect(await enterTimedFlows(new Date(Date.now() + MIN))).toBe(0);
    expect(never.id).toBeTruthy();
    // Two cuts close together are one, counted from the first price.
    await storeProduct(wooProduct(2, { price: "4.00", stock_status: "instock" }));
    expect((await db.select().from(products).where(eq(products.externalId, "2")))[0]).toMatchObject({ priceBeforeCents: 1250, priceCents: 400 });
    // Up again: no drop is remembered.
    await storeProduct(wooProduct(1, { price: "15.00" }));
    expect((await db.select().from(products).where(eq(products.externalId, "1")))[0]).toMatchObject({ priceBeforeCents: null, priceDroppedAt: null });
  });

  describe("phone numbers in forms", () => {
    async function phoneForm() {
      const f = await createForm({ name: "Phone", kind: "popup" });
      await expect(updateForm(f.id, { content: { ...f.content, askPhone: true } })).rejects.toThrow(/Write what people agree to/);
      await updateForm(f.id, { confirm: false, content: { ...f.content, askPhone: true, phoneNote: "Texts from Tea Shop.", phoneChannels: ["sms"] } });
      await setFormStatus(f.id, "live");
      return f.id;
    }
    const who = async (email: string) => (await db.select().from(contacts).where(eq(contacts.email, email)))[0];

    it("a new person's number is kept with consent for the channels named, and may be left out", async () => {
      const formId = await phoneForm();
      expect(await subscribe({ formId, email: "n@example.com", phone: "086 123 4567" })).toEqual({ ok: false, error: INVALID_PHONE });
      expect(await who("n@example.com")).toBeUndefined();
      await subscribe({ formId, email: "n@example.com", phone: "+353 86 123 4567" });
      expect(await who("n@example.com")).toMatchObject({ phone: "+353861234567", whatsappConsentAt: null });
      expect((await who("n@example.com")).smsConsentAt).toBeInstanceOf(Date);
      expect(await subscribe({ formId, email: "m@example.com" })).toEqual({ ok: true });
      expect((await who("m@example.com")).phone).toBeNull();
    });

    it("a stranger cannot put a number on someone else's address; the person's own browser can", async () => {
      const formId = await phoneForm();
      const c = await makeContact({ email: "known@example.com" });
      const stranger = randomUUID();
      expect(await subscribe({ formId, email: "known@example.com", phone: "+353861111111", visitorId: stranger })).toEqual({ ok: true });
      expect((await who("known@example.com")).phone).toBeNull();
      const own = randomUUID();
      await db.insert(visitors).values({ id: own, contactId: c.id });
      await subscribe({ formId, email: "known@example.com", phone: "+353862222222", visitorId: own });
      expect((await who("known@example.com")).phone).toBe("+353862222222");
    });
  });

  it("the site can say something left the cart", async () => {
    await addSite("https://shop.example.com");
    const visitorId = randomUUID();
    expect(await recordEvent({ visitorId, kind: "remove_from_cart", url: page(1), product: { id: "tea-1" } })).toBe(true);
    expect(await recordEvent({ visitorId, kind: "remove_from_cart", url: page(1) })).toBe(false);
    expect((await db.execute(sql`select kind from site_events`)).rows).toEqual([{ kind: "remove_from_cart" }]);
  });
});
