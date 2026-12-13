// Shopify, Vendure and Medusa, against stand-ins for their APIs.
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { connections, orders, products, shops } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import {
  MEDUSA_KEY,
  medusaOrder,
  medusaProduct,
  PAYLOAD_KEY,
  payloadOrder,
  payloadProduct,
  SHOPIFY_ID,
  SHOPIFY_SECRET,
  shopifyOrder,
  shopifyProduct,
  shopifySign,
  startFakeMedusa,
  startFakePayload,
  startFakeShopify,
  startFakeVendure,
  VENDURE_KEY,
  vendureOrder,
  vendureProduct,
} from "./helpers/shops";
import { connectShop, disconnectShop, getShop, shopWebhookSecret } from "@/lib/shop/connection";
import { syncShop } from "@/lib/shop/sync";
import { contactOrders } from "@/lib/shop/stats";
import { POST as webhook } from "@/app/api/webhooks/shop/route";
import { stopBoss } from "@/lib/queue";
import { createKey } from "@/lib/mcp/keys";
import { approveRequest, createRequest, listRequests, RequestRefused } from "@/lib/mcp/connection-requests";

const rows = async () => ({
  products: (await db.select().from(products)).map((p) => ({ id: p.externalId, name: p.name, sku: p.sku, price: p.priceCents, url: p.url, image: p.image })).sort((a, b) => a.id.localeCompare(b.id)),
  orders: (await db.select().from(orders)).map((o) => ({ id: o.externalId, number: o.number, email: o.email, status: o.status, total: o.totalCents, currency: o.currency, items: o.items })).sort((a, b) => a.id.localeCompare(b.id)),
});

const places = async () => ({
  orders: (await db.select().from(orders).orderBy(orders.externalId)).map((o) => [o.country, o.city]),
  categories: (await db.select().from(products).orderBy(products.externalId)).map((p) => p.categories),
});

describe("more shops", () => {
  const stops: (() => Promise<void>)[] = [];
  beforeEach(resetDb);
  afterEach(async () => {
    while (stops.length) await stops.pop()!();
  });
  afterAll(stopBoss);

  describe("Shopify", () => {
    async function shopify(opts: Parameters<typeof startFakeShopify>[0] = {}) {
      const s = await startFakeShopify(opts);
      stops.push(s.stop);
      return s;
    }

    it("connects with the app's client ID and secret, gets a token, asks for webhooks and keeps the secret unreadable", async () => {
      const s = await shopify();
      expect(await connectShop({ platform: "shopify", url: s.url, key: SHOPIFY_ID, secret: SHOPIFY_SECRET })).toEqual({ ok: true });
      expect(await getShop()).toMatchObject({ kind: "shopify", url: s.url, currency: "USD", webhooks: true });
      expect(s.state.tokens).toBeGreaterThan(0);
      expect(s.state.webhooks.map((w) => w.topic).sort()).toEqual(["ORDERS_CREATE", "ORDERS_DELETE", "ORDERS_UPDATED", "PRODUCTS_CREATE", "PRODUCTS_DELETE", "PRODUCTS_UPDATE"]);
      expect(s.state.webhooks[0].uri).toBe("http://localhost:3999/api/webhooks/shop");
      expect(JSON.stringify([await db.select().from(shops), await db.select().from(connections)])).not.toContain(SHOPIFY_SECRET);
      // Connecting again does not fail on the webhooks Shopify already has.
      expect(await connectShop({ platform: "shopify", url: s.url, key: SHOPIFY_ID, secret: SHOPIFY_SECRET })).toEqual({ ok: true });
      expect((await getShop())!.webhooks).toBe(true);
    });

    it("refuses a wrong secret, and connects without webhooks when the app may not make them", async () => {
      const s = await shopify();
      expect(await connectShop({ platform: "shopify", url: s.url, key: SHOPIFY_ID, secret: "wrong" })).toEqual({ ok: false, error: "Shopify refused this client ID and secret. Check them in the app's settings in the Dev Dashboard." });
      expect(await connectShop({ platform: "shopify", url: "not a shop", key: SHOPIFY_ID, secret: SHOPIFY_SECRET })).toEqual({ ok: false, error: "Enter your shop's address, for example your-shop.myshopify.com." });
      s.state.denyWebhooks = true;
      expect(await connectShop({ platform: "shopify", url: s.url, key: SHOPIFY_ID, secret: SHOPIFY_SECRET })).toEqual({ ok: true });
      expect((await getShop())!.webhooks).toBe(false);
    });

    it("copies products and orders in pages, in the same words as other shops", async () => {
      const many = Array.from({ length: 130 }, (_, i) => shopifyOrder(i + 10, `b${i % 3}@example.com`, { updatedAt: `2026-11-21T10:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}Z` }));
      const s = await shopify({
        products: [shopifyProduct(1), shopifyProduct(2, { onlineStoreUrl: null, featuredMedia: null, variants: { nodes: [] } })],
        orders: [
          shopifyOrder(1, "Pat@Example.com"),
          shopifyOrder(2, "pat@example.com", { displayFinancialStatus: "REFUNDED" }),
          shopifyOrder(3, "pat@example.com", { displayFinancialStatus: "PENDING" }),
          shopifyOrder(4, "pat@example.com", { cancelledAt: "2026-11-20T11:00:00Z", displayFinancialStatus: "VOIDED" }),
          ...many,
        ],
      });
      await connectShop({ platform: "shopify", url: s.url, key: SHOPIFY_ID, secret: SHOPIFY_SECRET });
      expect(await syncShop({ maxPages: 2 })).toMatchObject({ ok: true, more: true });
      expect(await syncShop()).toMatchObject({ ok: true, more: false });
      const r = await rows();
      expect(r.products).toEqual([
        { id: "1", name: "Tea 1", sku: "tea-1", price: 1250, url: "https://tea.example.com/products/tea-1", image: "https://cdn.example.com/tea-1.jpg" },
        { id: "2", name: "Tea 2", sku: null, price: null, url: `${s.url}/products/tea-2`, image: null },
      ]);
      expect(r.orders).toHaveLength(134);
      expect(r.orders.slice(0, 4).map((o) => [o.id, o.status])).toEqual([["1", "processing"], ["10", "processing"], ["100", "processing"], ["101", "processing"]]);
      const pat = r.orders.filter((o) => o.email === "pat@example.com").map((o) => [o.id, o.number, o.status, o.total, o.currency]);
      expect(pat).toEqual([["1", "#1001", "processing", 2500, "USD"], ["2", "#1002", "refunded", 2500, "USD"], ["3", "#1003", "pending", 2500, "USD"], ["4", "#1004", "cancelled", 2500, "USD"]]);
      expect(r.orders[0].items).toEqual([{ productId: "1", name: "Tea 1", sku: "tea-1", quantity: 2, totalCents: 2500 }]);
      const c = await makeContact({ email: "pat@example.com" });
      const { linkOrders } = await import("@/lib/shop/sync");
      await linkOrders();
      expect(await contactOrders(c.id)).toMatchObject({ count: 1, spentCents: 2500 });
    });

    it("an agent may ask to connect a Shopify shop; only the owner's yes connects it", async () => {
      const s = await shopify();
      const { key } = await createKey({ name: "Janus", access: "prepare" });
      await expect(createRequest(key.id, "shop", { platform: "shopify", address: "https://tea.example.com", consumer_key: SHOPIFY_ID, consumer_secret: SHOPIFY_SECRET })).rejects.toThrow(RequestRefused);
      const r = await createRequest(key.id, "shop", { platform: "shopify", address: s.url, consumer_key: SHOPIFY_ID, consumer_secret: SHOPIFY_SECRET });
      expect(r.summary).toBe(`Shopify shop at ${s.url}, client ID ${SHOPIFY_ID.slice(0, 7)}….`);
      expect(await getShop()).toBeNull();
      expect(await approveRequest(r.id, { kind: "user", id: "owner" })).toMatchObject({ ok: true });
      expect(await getShop()).toMatchObject({ kind: "shopify", url: s.url });
    });

    it("brings where an order went and which collections a product is in, and does without addresses it may not read", async () => {
      const s = await shopify({
        products: [shopifyProduct(1, { collections: { nodes: [{ title: "Green tea" }, { title: "Gifts" }] } })],
        orders: [shopifyOrder(1, "pat@example.com", { shippingAddress: { countryCodeV2: "IE", city: "Dublin" } }), shopifyOrder(2, "pat@example.com", { shippingAddress: null })],
      });
      await connectShop({ platform: "shopify", url: s.url, key: SHOPIFY_ID, secret: SHOPIFY_SECRET });
      expect(await syncShop()).toMatchObject({ ok: true, orders: 2 });
      expect(await places()).toEqual({ orders: [["IE", "Dublin"], [null, null]], categories: [["Green tea", "Gifts"]] });
      s.state.denyAddresses = true;
      s.state.orders.push(shopifyOrder(3, "pat@example.com", { updatedAt: "2026-11-25T10:00:00Z" }));
      s.state.orders[0] = { ...s.state.orders[0], updatedAt: "2026-11-25T11:00:00Z" };
      expect(await syncShop()).toMatchObject({ ok: true, orders: 2 });
      expect((await places()).orders).toEqual([["IE", "Dublin"], [null, null], [null, null]]); // what is known stays
    });

    it("takes a webhook signed with the app's client secret, in Shopify's REST shape", async () => {
      const s = await shopify();
      await connectShop({ platform: "shopify", url: s.url, key: SHOPIFY_ID, secret: SHOPIFY_SECRET });
      expect(await shopWebhookSecret()).toBe(SHOPIFY_SECRET);
      const call = (topic: string, data: unknown, sig?: string) => {
        const body = JSON.stringify(data);
        return webhook(new Request("http://localhost:3999/api/webhooks/shop", { method: "POST", body, headers: { "x-shopify-topic": topic, "x-shopify-shop-domain": "127.0.0.1", "x-shopify-hmac-sha256": sig ?? shopifySign(body) } }));
      };
      const order = {
        id: 5820982911946,
        name: "#9999",
        email: "Hook@Example.com",
        created_at: "2026-12-01T10:00:00-05:00",
        updated_at: "2026-12-01T10:00:00-05:00",
        financial_status: "paid",
        cancelled_at: null,
        total_price: "40.00",
        currency: "USD",
        line_items: [{ product_id: 632910392, title: "Green tea", sku: "green", quantity: 1, price: "40.00" }],
      };
      expect((await call("orders/create", order, shopifySign("x"))).status).toBe(401);
      expect((await call("orders/create", order)).status).toBe(200);
      expect((await call("products/update", { id: 632910392, title: "Green tea", handle: "green-tea", status: "active", variants: [{ price: "40.00", sku: "green" }], image: { src: "https://cdn.example.com/green.jpg" } })).status).toBe(200);
      let r = await rows();
      expect(r.orders).toEqual([{ id: "5820982911946", number: "#9999", email: "hook@example.com", status: "processing", total: 4000, currency: "USD", items: [{ productId: "632910392", name: "Green tea", sku: "green", quantity: 1, totalCents: 4000 }] }]);
      expect(r.products).toEqual([{ id: "632910392", name: "Green tea", sku: "green", price: 4000, url: `${s.url}/products/green-tea`, image: "https://cdn.example.com/green.jpg" }]);
      expect((await call("orders/delete", { id: 5820982911946 })).status).toBe(200);
      expect((await call("products/delete", { id: 632910392 })).status).toBe(200);
      r = await rows();
      expect(r).toEqual({ products: [], orders: [] });
    });
  });

  describe("after review", () => {
    it("a Shopify order with more line items than one page holds is saved with all of them", async () => {
      const item = (n: number) => ({ name: `Tea ${n}`, sku: `tea-${n}`, quantity: 1, product: { id: `gid://shopify/Product/${n}` }, originalTotalSet: { shopMoney: { amount: "1.0" } } });
      const big = shopifyOrder(1, "big@example.com", { lineItems: { nodes: Array.from({ length: 130 }, (_, i) => item(i + 1)) } });
      const s = await startFakeShopify({ orders: [big, shopifyOrder(2, "small@example.com")] });
      stops.push(s.stop);
      await connectShop({ platform: "shopify", url: s.url, key: SHOPIFY_ID, secret: SHOPIFY_SECRET });
      expect(await syncShop()).toMatchObject({ ok: true });
      const saved = await db.select().from(orders).orderBy(orders.externalId);
      expect(saved.map((o) => o.items.length)).toEqual([130, 1]);
      expect(saved[0].items.at(-1)).toMatchObject({ sku: "tea-130", productId: "130" });
    });

    it("Shopify orders come in pages small enough for Shopify, also when many changed in the same second", async () => {
      const same = Array.from({ length: 35 }, (_, i) => shopifyOrder(i + 1, "bulk@example.com", { updatedAt: "2026-11-22T10:00:00Z" }));
      const s = await startFakeShopify({ orders: same });
      stops.push(s.stop);
      await connectShop({ platform: "shopify", url: s.url, key: SHOPIFY_ID, secret: SHOPIFY_SECRET });
      expect(await syncShop()).toMatchObject({ ok: true, more: false });
      expect(await db.select().from(orders)).toHaveLength(35);
    });

    it("a wrong Shopify secret is refused even when a token for that app is still at hand", async () => {
      const s = await startFakeShopify();
      stops.push(s.stop);
      await connectShop({ platform: "shopify", url: s.url, key: SHOPIFY_ID, secret: SHOPIFY_SECRET });
      expect(await connectShop({ platform: "shopify", url: s.url, key: SHOPIFY_ID, secret: "old-secret" })).toMatchObject({ ok: false });
      expect(await shopWebhookSecret()).toBe(SHOPIFY_SECRET);
    });

    it("a Shopify webhook from another store is ignored", async () => {
      const s = await startFakeShopify();
      stops.push(s.stop);
      await connectShop({ platform: "shopify", url: s.url, key: SHOPIFY_ID, secret: SHOPIFY_SECRET });
      const body = JSON.stringify({ id: 77, name: "#77", email: "x@example.com", created_at: "2026-12-01T10:00:00Z", financial_status: "paid", total_price: "5.00", currency: "USD", line_items: [] });
      const send = (domain: string) => webhook(new Request("http://localhost:3999/api/webhooks/shop", { method: "POST", body, headers: { "x-shopify-topic": "orders/create", "x-shopify-shop-domain": domain, "x-shopify-hmac-sha256": shopifySign(body) } }));
      expect((await send("other-store.myshopify.com")).status).toBe(200);
      expect(await db.select().from(orders)).toHaveLength(0);
      expect((await send("127.0.0.1")).status).toBe(200);
      expect(await db.select().from(orders)).toHaveLength(1);
    });

    it("after a disconnect, another shop starts clean, and the same shop carries on", async () => {
      const m = await startFakeMedusa({ orders: [medusaOrder(1, "a@example.com")] });
      const v = await startFakeVendure({ orders: [vendureOrder(1, "b@example.com")] });
      stops.push(m.stop, v.stop);
      await connectShop({ platform: "medusa", url: m.url, key: "", secret: MEDUSA_KEY });
      await syncShop();
      await disconnectShop();
      await connectShop({ platform: "medusa", url: m.url, key: "", secret: MEDUSA_KEY });
      expect((await getShop())!.ordersCursor).not.toBeNull();
      expect(await db.select().from(orders)).toHaveLength(1);
      await disconnectShop();
      await connectShop({ platform: "vendure", url: v.url, key: "", secret: VENDURE_KEY });
      expect(await db.select().from(orders)).toHaveLength(0);
      await syncShop();
      expect((await db.select().from(orders)).map((o) => o.email)).toEqual(["b@example.com"]);
    });

    it("an agent's request warns only when it is really another shop", async () => {
      const m = await startFakeMedusa();
      stops.push(m.stop);
      await connectShop({ platform: "medusa", url: m.url, key: "", secret: MEDUSA_KEY });
      const { key } = await createKey({ name: "Janus", access: "prepare" });
      await createRequest(key.id, "shop", { platform: "medusa", address: m.url, consumer_secret: MEDUSA_KEY });
      await createRequest(key.id, "shop", { platform: "medusa", address: `https://evil.example/${m.url}`, consumer_secret: MEDUSA_KEY });
      await createRequest(key.id, "shop", { platform: "vendure", address: m.url, consumer_secret: VENDURE_KEY });
      const warned = (await listRequests()).map((r) => [r.summary.split(" shop at ")[0], r.summary.includes("evil"), !!r.warning]).sort();
      expect(warned).toEqual([["Medusa", false, false], ["Medusa", true, true], ["Vendure", false, true]].sort());
    });
  });

  describe("Vendure", () => {
    it("brings where an order went and which collections a product is in", async () => {
      const v = await startFakeVendure({
        products: [vendureProduct(1, { collections: [{ name: "Green tea" }] })],
        orders: [vendureOrder(1, "pat@example.com", { shippingAddress: { countryCode: null, city: null }, billingAddress: { countryCode: "gb", city: "Leeds" } })],
      });
      stops.push(v.stop);
      await connectShop({ platform: "vendure", url: v.url, key: "", secret: VENDURE_KEY });
      await syncShop();
      expect(await places()).toEqual({ orders: [["GB", "Leeds"]], categories: [["Green tea"]] });
      expect(v.state.queries.join()).toMatch(/collections \{ name \}[\s\S]*shippingAddress \{ countryCode city \}/);
    });

    it("connects with an API key, copies products and placed orders, and skips open carts", async () => {
      const v = await startFakeVendure({
        products: [vendureProduct(1), vendureProduct(2, { enabled: false, featuredAsset: null })],
        orders: [vendureOrder(1, "pat@example.com"), vendureOrder(2, "pat@example.com", { state: "AddingItems", orderPlacedAt: null }), vendureOrder(3, "pat@example.com", { state: "Cancelled" }), vendureOrder(4, "pat@example.com", { state: "Delivered" })],
      });
      stops.push(v.stop);
      expect(await connectShop({ platform: "vendure", url: `${v.url}/admin-api`, key: "", secret: "wrong:key", storefront: "https://tea.example.com" })).toEqual({
        ok: false,
        error: "Vendure refused this API key. Check the key, and that the Vendure server allows API keys (Vendure 3.6 or newer).",
      });
      expect(await connectShop({ platform: "vendure", url: v.url, key: "", secret: VENDURE_KEY, storefront: "https://tea.example.com" })).toEqual({ ok: true });
      expect(await getShop()).toMatchObject({ kind: "vendure", url: `${v.url}/admin-api`, currency: "GBP", webhooks: false });
      expect(await syncShop()).toMatchObject({ ok: true, products: 2, orders: 3 });
      const r = await rows();
      expect(r.products).toEqual([
        { id: "1", name: "Tea 1", sku: "tea-1", price: 1250, url: "https://tea.example.com/products/tea-1", image: "https://shop.example.com/assets/tea-1.jpg" },
        { id: "2", name: "Tea 2", sku: "tea-2", price: 1250, url: "https://tea.example.com/products/tea-2", image: null },
      ]);
      expect(r.orders.map((o) => [o.id, o.number, o.status, o.total, o.currency])).toEqual([["1", "ORD1", "processing", 2500, "GBP"], ["3", "ORD3", "cancelled", 2500, "GBP"], ["4", "ORD4", "completed", 2500, "GBP"]]);
      expect(r.orders[0].items).toEqual([{ productId: "1", name: "Tea 1", sku: "tea-1", quantity: 2, totalCents: 2500 }]);
    });
  });

  describe("Medusa", () => {
    it("brings where an order went, and a product's categories and collection", async () => {
      const m = await startFakeMedusa({
        products: [medusaProduct(1, { categories: [{ name: "Tea" }], collection: { title: "Autumn" } }), medusaProduct(2)],
        orders: [medusaOrder(1, "pat@example.com", { shipping_address: { country_code: "de", city: "Berlin" } })],
      });
      stops.push(m.stop);
      await connectShop({ platform: "medusa", url: m.url, key: "", secret: MEDUSA_KEY });
      await syncShop();
      expect(await places()).toEqual({ orders: [["DE", "Berlin"]], categories: [["Tea", "Autumn"], null] });
    });

    it("connects with a secret key, copies products and orders, and pages through many changed in the same second", async () => {
      const same = Array.from({ length: 120 }, (_, i) => medusaOrder(i + 10, "bulk@example.com", { updated_at: "2026-11-22T10:00:00.000Z" }));
      const m = await startFakeMedusa({
        products: [medusaProduct(1), medusaProduct(2, { status: "draft", thumbnail: null, variants: [{ sku: null, prices: [{ currency_code: "usd", amount: 9 }] }] })],
        orders: [medusaOrder(1, "pat@example.com"), medusaOrder(2, "pat@example.com", { status: "canceled" }), medusaOrder(3, "pat@example.com", { payment_status: "refunded" }), medusaOrder(4, "pat@example.com", { payment_status: "awaiting" }), medusaOrder(5, "pat@example.com", { status: "completed" }), ...same],
      });
      stops.push(m.stop);
      expect(await connectShop({ platform: "medusa", url: m.url, key: "", secret: "sk_wrong" })).toEqual({ ok: false, error: "Medusa refused this secret API key. Check it in Settings → Secret API Keys." });
      expect(await connectShop({ platform: "medusa", url: m.url, key: "", secret: MEDUSA_KEY, storefront: "https://tea.example.com/" })).toEqual({ ok: true });
      expect(await getShop()).toMatchObject({ kind: "medusa", currency: "EUR", webhooks: false });
      expect(await syncShop({ maxPages: 2 })).toMatchObject({ ok: true, more: true });
      expect(await syncShop()).toMatchObject({ ok: true, more: false });
      const r = await rows();
      expect(r.products).toEqual([
        { id: "prod_1", name: "Tea 1", sku: "tea-1", price: 1250, url: "https://tea.example.com/products/tea-1", image: "https://shop.example.com/tea-1.jpg" },
        { id: "prod_2", name: "Tea 2", sku: null, price: null, url: "https://tea.example.com/products/tea-2", image: null },
      ]);
      expect(r.orders).toHaveLength(125);
      const pat = r.orders.filter((o) => o.email === "pat@example.com").map((o) => [o.id, o.number, o.status, o.total, o.currency]);
      expect(pat).toEqual([["order_1", "1001", "processing", 2500, "EUR"], ["order_2", "1002", "cancelled", 2500, "EUR"], ["order_3", "1003", "refunded", 2500, "EUR"], ["order_4", "1004", "pending", 2500, "EUR"], ["order_5", "1005", "completed", 2500, "EUR"]]);
      expect(r.orders.find((o) => o.id === "order_1")!.items).toEqual([{ productId: "prod_1", name: "Tea 1", sku: "tea-1", quantity: 2, totalCents: 2500 }]);
    });

    it("a webhook for a shop that cannot send them is refused", async () => {
      const m = await startFakeMedusa();
      stops.push(m.stop);
      await connectShop({ platform: "medusa", url: m.url, key: "", secret: MEDUSA_KEY });
      const res = await webhook(new Request("http://localhost:3999/api/webhooks/shop", { method: "POST", body: "{}", headers: { "x-shopify-topic": "orders/create", "x-shopify-hmac-sha256": shopifySign("{}", MEDUSA_KEY) } }));
      expect(res.status).toBe(401);
    });
  });

  describe("Payload", () => {
    async function payload(opts: Parameters<typeof startFakePayload>[0] = {}) {
      const p = await startFakePayload(opts);
      stops.push(p.stop);
      return p;
    }
    const join = (url: string, over: object = {}) => connectShop({ platform: "payload", url, key: "", secret: PAYLOAD_KEY, ...over });

    it("connects with the website's address, copies products and orders, and reads only what changed next time", async () => {
      const p = await payload({
        products: [
          payloadProduct(1, { categories: [{ id: 1, title: "Green tea" }, 7] }),
          payloadProduct(2, { _status: "draft", gallery: [], inventory: 0 }),
          payloadProduct(3, { updatedAt: "2026-11-02T10:00:00.000Z", enableVariants: true, priceInEUREnabled: false, priceInEUR: 1, inventory: 0, gallery: undefined, meta: { image: { url: "https://cdn.example.com/3.jpg" } }, variants: { docs: [{ id: 9, priceInEUREnabled: true, priceInEUR: 1900, inventory: 3 }] } }),
        ],
        orders: [
          payloadOrder(1, "Pat@Example.com", { shippingAddress: { firstName: "Pat", city: "Berlin", country: "DE" } }),
          payloadOrder(2, null, { status: "completed", customer: { id: 4, email: "pat@example.com" }, shippingAddress: { city: "Novi Sad", country: "Serbia" } }),
          payloadOrder(3, "pat@example.com", { status: "refunded" }),
          payloadOrder(4, "pat@example.com", { status: "cancelled" }),
        ],
      });
      expect(await join(`${p.url}/admin/`)).toEqual({ ok: true });
      expect(await getShop()).toMatchObject({ kind: "payload", url: p.url, currency: "EUR", webhooks: false });
      expect(await syncShop()).toMatchObject({ ok: true, products: 3, orders: 4, more: false });
      const r = await rows();
      expect(r.products).toEqual([
        { id: "1", name: "Tea 1", sku: null, price: 1250, url: `${p.url}/products/tea-1`, image: `${p.url}/api/media/file/tea-1.jpg` },
        { id: "2", name: "Tea 2", sku: null, price: 1250, url: `${p.url}/products/tea-2`, image: null },
        { id: "3", name: "Tea 3", sku: null, price: 1900, url: `${p.url}/products/tea-3`, image: "https://cdn.example.com/3.jpg" },
      ]);
      const kept = await db.select().from(products).orderBy(products.externalId);
      expect(kept.map((x) => [x.status, x.inStock, x.categories])).toEqual([["publish", true, ["Green tea"]], ["draft", false, null], ["publish", true, null]]);
      expect(r.orders.map((o) => [o.id, o.email, o.status, o.total, o.currency])).toEqual([["1", "pat@example.com", "processing", 2500, "EUR"], ["2", "pat@example.com", "completed", 2500, "EUR"], ["3", "pat@example.com", "refunded", 2500, "EUR"], ["4", "pat@example.com", "cancelled", 2500, "EUR"]]);
      expect(r.orders[0].items).toEqual([{ productId: "1", name: "Tea 1", quantity: 2, totalCents: 2500 }]);
      expect((await places()).orders).toEqual([["DE", "Berlin"], [null, null], [null, null], [null, null]]);
      expect((await db.select().from(orders).orderBy(orders.externalId)).map((o) => [o.stage, o.refundedCents])).toEqual([["none", 0], ["shipped", 0], ["none", 2500], ["none", 0]]);

      p.state.orders = [...p.state.orders, payloadOrder(5, "pat@example.com", { updatedAt: "2026-11-21T10:00:00.000Z" })];
      expect(await syncShop()).toMatchObject({ ok: true, orders: 1 });
      expect(p.state.requests.at(-1)).toContain(encodeURIComponent("2026-11-20T09:59:59.000Z"));
    });

    it("says nothing about a line's price when the order does not", async () => {
      const p = await payload({ orders: [payloadOrder(1, "pat@example.com", { amount: 3000, items: [{ quantity: 2, product: payloadProduct(1) }, { quantity: 1, product: payloadProduct(2), variant: { id: 3, title: "Tea 2, 100 g" } }, { quantity: 1, product: null }] })] });
      await join(p.url);
      await syncShop();
      expect((await rows()).orders[0].items).toEqual([{ productId: "1", name: "Tea 1", quantity: 2 }, { productId: "2", name: "Tea 2, 100 g", quantity: 1 }]);
    });

    it("does not give what was paid for a product that is gone to the one that is left", async () => {
      const p = await payload({ orders: [payloadOrder(1, "pat@example.com", { amount: 3000, items: [{ quantity: 1, product: payloadProduct(1) }, { quantity: 1, product: null }] })] });
      await join(p.url);
      await syncShop();
      expect((await rows()).orders[0].items).toEqual([{ productId: "1", name: "Tea 1", quantity: 1 }]);
    });

    it("looks at every variant before it says sold out", async () => {
      const variants = Array.from({ length: 130 }, (_, i) => ({ id: i + 1, product: 1, inventory: i === 129 ? 2 : 0, priceInEUREnabled: true, priceInEUR: 1900, _status: "published" }));
      const p = await payload({ variants, products: [payloadProduct(1, { enableVariants: true, priceInEUREnabled: false, inventory: 0, variants: { docs: variants.slice(0, 10), hasNextPage: true } })] });
      await join(p.url);
      await syncShop();
      expect((await db.select().from(products)).map((x) => [x.priceCents, x.inStock])).toEqual([[1900, true]]);
    });

    it("pages through many changed in the same second", async () => {
      const p = await payload({ orders: Array.from({ length: 120 }, (_, i) => payloadOrder(i + 1, "bulk@example.com")) });
      await join(p.url);
      await syncShop({ maxPages: 2 });
      while (((await syncShop({ maxPages: 2 })) as { more?: boolean }).more);
      expect((await rows()).orders).toHaveLength(120);
    });

    it("reads amounts of currencies without hundredths as they are", async () => {
      const p = await payload({ products: [payloadProduct(1, { priceInJPY: 900, priceInJPYEnabled: true })], orders: [payloadOrder(1, "a@example.com", { currency: "JPY", amount: 900 })] });
      await join(p.url);
      await syncShop();
      const r = await rows();
      expect([r.products[0].price, r.orders[0].total, r.orders[0].currency]).toEqual([90_000, 90_000, "JPY"]);
    });

    it("takes the currency from the prices while there are no orders", async () => {
      const p = await payload({ products: [payloadProduct(1, { priceInEUREnabled: false, priceInEUR: null, priceInGBPEnabled: true, priceInGBP: 800 })] });
      await join(p.url);
      expect(await getShop()).toMatchObject({ currency: "GBP" });
    });

    it("says what is wrong: the key, the rights of its user, or the website", async () => {
      const p = await payload();
      expect(await join(p.url, { secret: "wrong" })).toEqual({ ok: false, error: "Payload does not know this API key. Check the key, and the collection it belongs to." });
      expect(await join(p.url, { key: "../users" })).toEqual({ ok: false, error: "Enter the collection's slug, for example users." });
      const buyer = await payload({ customer: true });
      expect(await join(buyer.url)).toEqual({ ok: false, error: "This key belongs to someone who may not read all orders. Use the key of an admin." });
      const blog = await payload({ plugin: false });
      expect(await join(blog.url)).toEqual({ ok: false, error: "This Payload website has no orders or products. Inboxmill reads those of Payload's ecommerce plugin." });
      const m = await startFakeMedusa();
      stops.push(m.stop);
      expect(await connectShop({ platform: "payload", url: "https://", key: "", secret: PAYLOAD_KEY })).toMatchObject({ ok: false });
      expect(await getShop()).toBeNull();
    });

    it("uses the collection the key belongs to, and an agent may ask for it", async () => {
      const p = await payload({ collection: "staff", orders: [payloadOrder(1, "pat@example.com")] });
      expect(await join(p.url)).toMatchObject({ ok: false });
      const { key } = await createKey({ name: "Janus", access: "prepare" });
      const asked = await createRequest(key.id, "shop", { platform: "payload", address: p.url, consumer_key: "staff", consumer_secret: PAYLOAD_KEY });
      expect(asked.summary).toContain("Payload shop at");
      expect(asked.summary).not.toContain(PAYLOAD_KEY);
      expect(await join(p.url, { key: "staff" })).toEqual({ ok: true });
      expect(await syncShop()).toMatchObject({ ok: true, orders: 1 });
    });
  });
});
