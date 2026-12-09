import { createHmac } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { orders, products, sends, events, shops, connections } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { startFakeWoo, wooOrder, wooProduct, WOO_KEY, WOO_SECRET } from "./helpers/woo";
import { connectShop, disconnectShop, getShop, shopKeys, shopWebhookSecret } from "@/lib/shop/connection";
import { linkOrders, storeOrder, syncShop } from "@/lib/shop/sync";
import { campaignRevenue, contactOrders, shopOverview } from "@/lib/shop/stats";
import { upsertContact } from "@/lib/contacts/service";
import { createCampaign } from "@/lib/campaigns/service";
import { POST as webhook } from "@/app/api/webhooks/shop/route";
import { stopBoss } from "@/lib/queue";

type Woo = Awaited<ReturnType<typeof startFakeWoo>>;
const days = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 19);

describe("shop connection", () => {
  let woo: Woo;
  beforeEach(async () => {
    await resetDb();
  });
  afterEach(async () => {
    await woo?.stop();
  });
  afterAll(stopBoss);
  const connect = async (w: Woo) => expect(await connectShop({ url: w.url, key: WOO_KEY, secret: WOO_SECRET })).toEqual({ ok: true });

  it("connects with working keys, keeps the secret unreadable and registers webhooks", async () => {
    woo = await startFakeWoo({ products: [wooProduct(1)] });
    await connect(woo);
    const shop = (await getShop())!;
    expect(shop).toMatchObject({ url: woo.url, currency: "EUR", webhooks: true });
    expect(await shopKeys(shop)).toEqual({ url: woo.url, key: WOO_KEY, secret: WOO_SECRET });
    expect(JSON.stringify([await db.select().from(shops), await db.select().from(connections)])).not.toContain(WOO_SECRET);
    expect(woo.state.webhooks.map((h) => h.topic).sort()).toEqual(["order.created", "order.deleted", "order.updated", "product.created", "product.deleted", "product.updated"]);
    expect(woo.state.webhooks[0]).toMatchObject({ delivery_url: "http://localhost:3999/api/webhooks/shop" });
    expect(woo.state.webhooks[0].secret).toBe(await shopWebhookSecret());
  });

  it("explains what is wrong with a bad address, bad keys, or something that is not a shop", async () => {
    woo = await startFakeWoo();
    expect(await connectShop({ url: "http://shop.example.com", key: WOO_KEY, secret: WOO_SECRET })).toEqual({ ok: false, error: "The shop's address must start with https://." });
    expect(await connectShop({ url: "not an address", key: WOO_KEY, secret: WOO_SECRET })).toEqual({ ok: false, error: "Enter your shop's address, for example https://shop.example.com." });
    expect(await connectShop({ url: woo.url, key: WOO_KEY, secret: "wrong" })).toEqual({ ok: false, error: "The shop refused these keys. Check the consumer key and secret." });
    woo.state.mode = "html";
    expect(await connectShop({ url: woo.url, key: WOO_KEY, secret: WOO_SECRET })).toEqual({ ok: false, error: "That address did not answer like a WooCommerce shop." });
    await woo.stop();
    expect(await connectShop({ url: woo.url, key: WOO_KEY, secret: WOO_SECRET })).toEqual({ ok: false, error: "Could not reach the shop. Check the address." });
    expect(await getShop()).toBeNull();
  });

  it("still connects when the keys may not create webhooks, and says so", async () => {
    woo = await startFakeWoo();
    woo.state.mode = "no-webhooks";
    await connect(woo);
    expect((await getShop())!.webhooks).toBe(false);
  });

  it("copies products and orders in pages and picks up where it stopped", async () => {
    const many = Array.from({ length: 250 }, (_, i) => wooOrder(i + 1, `buyer${i % 5}@example.com`, { date_modified_gmt: `2026-11-${String(1 + Math.floor(i / 10)).padStart(2, "0")}T10:00:${String(i % 60).padStart(2, "0")}` }));
    woo = await startFakeWoo({ products: [wooProduct(1), wooProduct(2, { price: "", images: [] })], orders: many });
    await connect(woo);
    expect(await syncShop({ maxPages: 2 })).toMatchObject({ ok: true, more: true });
    const part = (await db.select().from(orders)).length;
    expect(part).toBeGreaterThanOrEqual(100);
    expect(part).toBeLessThan(250);
    expect(await syncShop()).toMatchObject({ ok: true, more: false });
    expect(await db.select().from(orders)).toHaveLength(250);
    expect((await db.select().from(products)).map((p) => [p.externalId, p.name, p.priceCents]).sort()).toEqual([["1", "Tea 1", 1250], ["2", "Tea 2", null]]);
    // Nothing changed in the shop: the next round asks, and stores nothing new.
    woo.state.orders.push(wooOrder(999, "late@example.com", { date_modified_gmt: "2026-12-05T09:00:00" }));
    expect(await syncShop()).toMatchObject({ ok: true, orders: 1 });
    expect((await getShop())!.lastSyncAt).not.toBeNull();
  });

  it("records a failing shop and works again when the shop does", async () => {
    woo = await startFakeWoo({ orders: [wooOrder(1, "a@example.com")] });
    await connect(woo);
    woo.state.mode = "error";
    expect(await syncShop()).toEqual({ ok: false, error: "The shop answered with an error (500)." });
    expect((await getShop())!.lastError).toBe("The shop answered with an error (500).");
    woo.state.mode = "ok";
    expect(await syncShop()).toMatchObject({ ok: true, orders: 1 });
    expect((await getShop())!.lastError).toBeNull();
  });

  it("joins orders to contacts by address, also for someone who subscribes later", async () => {
    const known = await makeContact({ email: "known@example.com" });
    woo = await startFakeWoo({ orders: [wooOrder(1, "Known@Example.com"), wooOrder(2, "later@example.com"), wooOrder(3, "later@example.com", { status: "refunded" })] });
    await connect(woo);
    await syncShop();
    expect(await contactOrders(known.id)).toMatchObject({ count: 1, spentCents: 2500 });
    const { contact } = await upsertContact({ email: "later@example.com" });
    const later = await contactOrders(contact.id);
    expect(later.orders).toHaveLength(2);
    expect(later).toMatchObject({ count: 1, spentCents: 2500 }); // the refunded one is listed but not counted
  });

  it("stores the same order once, with the newest data", async () => {
    woo = await startFakeWoo();
    await connect(woo);
    await Promise.all([storeOrder(wooOrder(7, "x@example.com", { status: "processing" })), storeOrder(wooOrder(7, "x@example.com", { status: "processing" }))]);
    await storeOrder(wooOrder(7, "x@example.com", { status: "completed", total: "30.00" }));
    expect((await db.select().from(orders)).map((o) => [o.status, o.totalCents])).toEqual([["completed", 3000]]);
    expect(await storeOrder({ id: "junk" })).toBe(false);
    expect(await storeOrder(wooOrder(8, "not an address"))).toBe(true); // kept, joined to nobody
  });

  it("credits a campaign with an order placed within five days after a click", async () => {
    const p = await makeContact({ email: "clicker@example.com" });
    const camp = await createCampaign("Autumn teas");
    const [send] = await db.insert(sends).values({ campaignId: camp.id, contactId: p.id, email: p.email, status: "sent" }).returning();
    await db.insert(events).values({ sendId: send.id, campaignId: camp.id, kind: "click", createdAt: new Date(Date.now() - 3 * 86_400_000) });
    woo = await startFakeWoo();
    await connect(woo);
    await storeOrder(wooOrder(1, p.email, { date_created_gmt: days(1), total: "40.00" }));
    await storeOrder(wooOrder(2, p.email, { date_created_gmt: days(4) })); // before the click
    await storeOrder(wooOrder(3, p.email, { date_created_gmt: days(1), status: "cancelled" }));
    await db.execute(sql`update events set created_at = now() - interval '9 days'`);
    await storeOrder(wooOrder(4, p.email, { date_created_gmt: days(1) })); // the click is now too old
    expect((await campaignRevenue([camp.id])).get(camp.id)).toEqual({ orders: 1, revenueCents: 4000 });
    const o = await shopOverview(30);
    expect(o).toMatchObject({ connected: true, currency: "EUR", orders: 3, revenueCents: 9000, fromCampaigns: { orders: 1, revenueCents: 4000 } });
  });

  it("takes a signed webhook and refuses everything else", async () => {
    woo = await startFakeWoo();
    await connect(woo);
    const secret = (await shopWebhookSecret())!;
    const call = (body: string, opts: { sig?: string | null; topic?: string } = {}) => {
      const sig = opts.sig === undefined ? createHmac("sha256", secret).update(body).digest("base64") : opts.sig;
      return webhook(new Request("http://localhost:3999/api/webhooks/shop", { method: "POST", body, headers: { "x-wc-webhook-topic": opts.topic ?? "order.created", ...(sig ? { "x-wc-webhook-signature": sig } : {}) } }));
    };
    const body = JSON.stringify(wooOrder(5, "hook@example.com"));
    expect((await call(body, { sig: null })).status).toBe(401);
    expect((await call(body, { sig: "AAAA" })).status).toBe(401);
    expect((await call(body, { sig: createHmac("sha256", "other").update(body).digest("base64") })).status).toBe(401);
    expect(await db.select().from(orders)).toHaveLength(0);
    expect((await call(body)).status).toBe(200);
    expect((await call(JSON.stringify(wooProduct(9)), { topic: "product.updated" })).status).toBe(200);
    expect((await call("webhook_id=3")).status).toBe(200); // WooCommerce's first hello
    expect((await call("x".repeat(1_100_000))).status).toBe(413);
    expect(await db.select().from(orders)).toHaveLength(1);
    expect(await db.select().from(products)).toHaveLength(1);
    await disconnectShop();
    expect((await call(body)).status).toBe(401);
    expect(await getShop()).toBeNull();
    expect(await db.select().from(orders)).toHaveLength(1); // what was copied stays
    expect(await linkOrders()).toBe(0);
  });

  it("adds up very large amounts without failing", async () => {
    const p = await makeContact({ email: "big@example.com" });
    woo = await startFakeWoo();
    await connect(woo);
    expect(await storeOrder(wooOrder(1, p.email, { date_created_gmt: days(1), total: "25000000.00" }))).toBe(true);
    expect(await storeOrder(wooOrder(2, p.email, { date_created_gmt: days(2), total: "30000000.00" }))).toBe(true);
    expect((await shopOverview(30)).revenueCents).toBe(5_500_000_000);
    expect((await contactOrders(p.id)).spentCents).toBe(5_500_000_000);
  });

  it("gets through thousands of rows changed in the same second, a few pages at a time", async () => {
    woo = await startFakeWoo({ orders: Array.from({ length: 450 }, (_, i) => wooOrder(i + 1, "bulk@example.com", { date_modified_gmt: "2026-11-05T10:00:00" })) });
    await connect(woo);
    let rounds = 0;
    for (;;) {
      const r = await syncShop({ maxPages: 2 });
      expect(r.ok).toBe(true);
      if (++rounds > 10) throw new Error("The copy does not finish.");
      if (r.ok && !r.more) break;
    }
    expect(await db.select().from(orders)).toHaveLength(450);
  }, 60_000);

  it("says so when the shop is too old to report what changed, instead of copying everything for ever", async () => {
    woo = await startFakeWoo({ orders: [wooOrder(1, "a@example.com", { date_modified_gmt: "2026-11-01T10:00:00" }), wooOrder(2, "a@example.com", { date_modified_gmt: "2026-11-09T10:00:00" })] });
    await connect(woo);
    expect(await syncShop()).toMatchObject({ ok: true, orders: 2 });
    woo.state.ignoreModifiedAfter = true;
    expect(await syncShop()).toEqual({ ok: false, error: "This shop ignores the question \"what changed since\". Update WooCommerce to version 5.8 or newer." });
  });

  it("tells a slow shop apart from a wrong address", async () => {
    woo = await startFakeWoo({ orders: [wooOrder(1, "a@example.com")] });
    await connect(woo);
    woo.state.delayMs = 300;
    expect(await syncShop({ timeoutMs: 50 })).toEqual({ ok: false, error: "The shop took too long to answer. Inboxmill tries again by itself." });
    woo.state.delayMs = 0;
    expect(await syncShop()).toMatchObject({ ok: true, orders: 1 });
    expect(woo.state.requests.filter((r) => r.includes("/orders")).every((r) => r.includes("_fields="))).toBe(true);
  });

  it("keeps what was copied when the same shop is connected again, and starts clean for another shop", async () => {
    woo = await startFakeWoo({ products: [wooProduct(1)], orders: [wooOrder(1, "a@example.com")] });
    await connect(woo);
    await syncShop();
    await connect(woo);
    expect(await db.select().from(orders)).toHaveLength(1);
    expect((await getShop())!.ordersCursor).not.toBeNull();
    const other = await startFakeWoo({ orders: [wooOrder(1, "someone-else@example.com", { total: "99.00" })] });
    try {
      await connect(other);
      expect(await db.select().from(orders)).toHaveLength(0);
      expect(await db.select().from(products)).toHaveLength(0);
      await syncShop();
      expect((await db.select().from(orders)).map((o) => [o.email, o.totalCents])).toEqual([["someone-else@example.com", 9900]]);
    } finally {
      await other.stop();
    }
  });

  it("removes an order or product the shop deleted or put in the trash", async () => {
    woo = await startFakeWoo();
    await connect(woo);
    expect(woo.state.webhooks.map((h) => h.topic)).toEqual(expect.arrayContaining(["order.deleted", "product.deleted"]));
    const secret = (await shopWebhookSecret())!;
    const call = (topic: string, body: string) =>
      webhook(new Request("http://localhost:3999/api/webhooks/shop", { method: "POST", body, headers: { "x-wc-webhook-topic": topic, "x-wc-webhook-signature": createHmac("sha256", secret).update(body).digest("base64") } }));
    await storeOrder(wooOrder(1, "a@example.com"));
    await storeOrder(wooOrder(2, "a@example.com"));
    await call("product.updated", JSON.stringify(wooProduct(5)));
    expect((await call("order.deleted", JSON.stringify({ id: 1 }))).status).toBe(200);
    expect((await call("order.updated", JSON.stringify(wooOrder(2, "a@example.com", { status: "trash" })))).status).toBe(200);
    expect((await call("product.deleted", JSON.stringify({ id: 5 }))).status).toBe(200);
    expect(await db.select().from(orders)).toHaveLength(0);
    expect(await db.select().from(products)).toHaveLength(0);
  });
});
