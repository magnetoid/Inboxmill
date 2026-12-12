// What happens to an order starts flows, and its emails can show the order.
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { flowRuns, orders } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { startFakeSmtp } from "./helpers/smtp";
import { startFakeTwilio, TWILIO_SID, TWILIO_TOKEN } from "./helpers/twilio";
import { startFakeWoo, WOO_KEY, WOO_SECRET, wooOrder, wooProduct } from "./helpers/woo";
import { MEDUSA_KEY, medusaOrder, SHOPIFY_ID, SHOPIFY_SECRET, shopifyOrder, startFakeMedusa, startFakeShopify, startFakeVendure, VENDURE_KEY, vendureOrder } from "./helpers/shops";
import { saveProvider } from "@/lib/providers";
import { setChannelConsent, setPhone } from "@/lib/channels/consent";
import { saveTextSettings } from "@/lib/channels/settings";
import { createFlow, getFlow, setFlowStatus, updateFlow, type StepInput } from "@/lib/flows/service";
import { advanceFlows } from "@/lib/flows/engine";
import { campaignHtml, getCampaign, sendTest, updateCampaign } from "@/lib/campaigns/service";
import { runCampaign } from "@/lib/campaigns/send";
import { connectShop } from "@/lib/shop/connection";
import { shopConnector } from "@/lib/shop/connectors";
import { storeOrder, storeProduct, syncShop } from "@/lib/shop/sync";
import type { ShopOrder } from "@/lib/shop/types";
import { allSteps, type Trigger } from "@/lib/flows/types";
import { stopBoss } from "@/lib/queue";

const DAY = 24;
const gmt = (hoursAgo = 1) => new Date(Date.now() - hoursAgo * 3600_000).toISOString().slice(0, 19);
const fresh = (id: number, email: string, over: Record<string, unknown> = {}) => wooOrder(id, email, { status: "processing", date_created_gmt: gmt(), date_modified_gmt: gmt(), ...over });
const tracked = { meta_data: [{ key: "_wc_shipment_tracking_items", value: [{ tracking_provider: "dhl", tracking_number: "JD0001", custom_tracking_link: "https://track.example.com/JD0001" }] }] };

describe("flows about an order", () => {
  let smtp: Awaited<ReturnType<typeof startFakeSmtp>>;
  const stops: (() => Promise<void>)[] = [];
  beforeEach(async () => {
    await resetDb();
    smtp = await startFakeSmtp();
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Tea Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
  });
  afterEach(async () => {
    await smtp.stop();
    while (stops.length) await stops.pop()!();
  });
  afterAll(stopBoss);

  async function live(trigger: Trigger, opts: { steps?: StepInput[]; subject?: string; blocks?: object[] } = {}) {
    const f = await createFlow({ name: "Order", trigger });
    const made = await updateFlow(f.id, { steps: opts.steps ?? [{ type: "email" }] });
    for (const s of allSteps(made.steps)) if (s.type === "email") await updateCampaign(s.campaignId, { subject: opts.subject ?? "Order {{order_number}}", blocks: (opts.blocks as never) ?? [{ id: "a", type: "text", text: "Hello" }] });
    expect(await setFlowStatus(f.id, "live")).toEqual({ ok: true });
    return (await getFlow(f.id))!;
  }
  async function go(f: { steps: Parameters<typeof allSteps>[0] }, now?: Date) {
    await advanceFlows(now);
    for (const s of allSteps(f.steps)) if (s.type === "email") await runCampaign(s.campaignId, { sleep: async () => {} });
  }
  const runs = (flowId: string) => db.select().from(flowRuns).where(eq(flowRuns.flowId, flowId));
  const subjects = () => smtp.messages.map((m) => m.subject);

  describe("starts", () => {
    beforeEach(() => makeContact({ email: "ana@example.com" }));

    it("every order starts the flow when asked to, the first one only otherwise", async () => {
      const every = await live({ type: "order_placed", every: true });
      const once = await live({ type: "order_placed" }, { subject: "Once" });
      await storeOrder(fresh(1, "ana@example.com"));
      await go(every);
      await go(once);
      await storeOrder(fresh(2, "ana@example.com"));
      await storeOrder(fresh(2, "ana@example.com", { status: "completed" }));
      await go(every);
      await go(once);
      expect(subjects().sort()).toEqual(["Once", "Order 1001", "Order 1002"]);
    });

    it("two orders do not wait for each other", async () => {
      const f = await live({ type: "order_placed", every: true }, { steps: [{ type: "wait", amount: 1, unit: "days" }, { type: "email" }] });
      await storeOrder(fresh(1, "ana@example.com"));
      await storeOrder(fresh(2, "ana@example.com"));
      expect((await runs(f.id)).map((r) => r.status)).toEqual(["waiting", "waiting"]);
    });

    it("an order that is sent, then delivered", async () => {
      const shipped = await live({ type: "order_shipped" }, { subject: "Sent {{order_number}}" });
      const delivered = await live({ type: "order_delivered" }, { subject: "Delivered {{order_number}}" });
      await storeOrder(fresh(1, "ana@example.com"));
      await go(shipped);
      expect(subjects()).toEqual([]);
      await storeOrder(fresh(1, "ana@example.com", { status: "completed" }));
      await storeOrder(fresh(1, "ana@example.com", { status: "completed", number: "1001" }));
      await go(shipped);
      await go(delivered);
      expect(subjects()).toEqual(["Sent 1001"]);
      await storeOrder(fresh(1, "ana@example.com", { status: "delivered" }));
      await go(shipped);
      await go(delivered);
      expect(subjects()).toEqual(["Sent 1001", "Delivered 1001"]);
      // Still counts as a paid order.
      expect((await db.select().from(orders))[0]).toMatchObject({ status: "completed", stage: "delivered" });
    });

    it("sent and delivered at once says only delivered", async () => {
      const shipped = await live({ type: "order_shipped" });
      const delivered = await live({ type: "order_delivered" });
      await storeOrder(fresh(1, "ana@example.com"));
      await storeOrder(fresh(1, "ana@example.com", { status: "delivered" }));
      expect([(await runs(shipped.id)).length, (await runs(delivered.id)).length]).toEqual([0, 1]);
    });

    it("says nothing about orders from before this was kept, or old ones copied for the first time", async () => {
      const f = await live({ type: "order_shipped" });
      await storeOrder(fresh(1, "ana@example.com"));
      await db.update(orders).set({ stage: null, refundedCents: null });
      await storeOrder(fresh(1, "ana@example.com", { status: "completed" }));
      expect((await db.select().from(orders))[0].stage).toBe("shipped");
      await storeOrder(fresh(2, "ana@example.com", { status: "completed", date_created_gmt: gmt(30 * DAY) }));
      expect(await runs(f.id)).toHaveLength(0);
      // Known before and sent late is news; placed half a year ago is not.
      await storeOrder(fresh(3, "ana@example.com", { date_created_gmt: gmt(30 * DAY) }));
      await storeOrder(fresh(3, "ana@example.com", { status: "completed", date_created_gmt: gmt(30 * DAY) }));
      await storeOrder(fresh(4, "ana@example.com", { date_created_gmt: gmt(180 * DAY) }));
      await storeOrder(fresh(4, "ana@example.com", { status: "completed", date_created_gmt: gmt(180 * DAY) }));
      expect(await runs(f.id)).toHaveLength(1);
    });

    it("each refund is its own occasion and says how much", async () => {
      const f = await live({ type: "order_refunded" }, { subject: "Back: {{order_refund}}" });
      await storeOrder(fresh(1, "ana@example.com", { refunds: [] }));
      await storeOrder(fresh(1, "ana@example.com", { refunds: [{ id: 5, total: "-5.00" }] }));
      await storeOrder(fresh(1, "ana@example.com", { refunds: [{ id: 5, total: "-5.00" }] }));
      await go(f);
      await storeOrder(fresh(1, "ana@example.com", { status: "refunded", refunds: [{ id: 5, total: "-5.00" }, { id: 6, total: "-20.00" }] }));
      await go(f);
      expect(subjects()).toEqual(["Back: €5.00", "Back: €20.00"]);
    });

    it("a refund marked only by the status is the whole order", async () => {
      const f = await live({ type: "order_refunded" }, { subject: "Back: {{order_refund}}" });
      await storeOrder(fresh(1, "ana@example.com"));
      await storeOrder(fresh(1, "ana@example.com", { status: "refunded" }));
      await go(f);
      expect(subjects()).toEqual(["Back: €25.00"]);
    });

    it("only an order that was placed for real can be cancelled", async () => {
      const f = await live({ type: "order_cancelled" });
      await storeOrder(fresh(1, "ana@example.com", { status: "pending" }));
      await storeOrder(fresh(1, "ana@example.com", { status: "cancelled" }));
      await storeOrder(fresh(2, "ana@example.com", { status: "cancelled" }));
      expect(await runs(f.id)).toHaveLength(0);
      await storeOrder(fresh(3, "ana@example.com"));
      await storeOrder(fresh(3, "ana@example.com", { status: "cancelled" }));
      await storeOrder(fresh(4, "ana@example.com", { status: "on-hold" }));
      await storeOrder(fresh(4, "ana@example.com", { status: "cancelled" }));
      await go(f);
      expect(subjects().sort()).toEqual(["Order 1003", "Order 1004"]);
    });

    it("nobody is asked for a review of an order that was cancelled since", async () => {
      const f = await live({ type: "order_shipped" }, { steps: [{ type: "wait", amount: 10, unit: "days" }, { type: "email" }] });
      await storeOrder(fresh(1, "ana@example.com"));
      await storeOrder(fresh(1, "ana@example.com", { status: "completed" }));
      await go(f);
      await storeOrder(fresh(1, "ana@example.com", { status: "refunded" }));
      await go(f, new Date(Date.now() + 11 * DAY * 3600_000));
      expect(subjects()).toEqual([]);
      expect((await runs(f.id))[0]).toMatchObject({ status: "left", reason: "The order was cancelled." });
    });
  });

  describe("what the shops say", () => {
    type Seen = Pick<ShopOrder, "status" | "stage" | "refundedCents" | "tracking" | "firstName" | "lastName">;
    async function read(platform: "woocommerce" | "shopify" | "vendure" | "medusa", url: string, key: string, secret: string): Promise<Seen[]> {
      const rows = await shopConnector(platform).list({ url, key, secret }, "orders", { cursor: null, offset: 0, limit: 10 });
      return rows.map((r) => r.item as ShopOrder).sort((a, b) => a.externalId.localeCompare(b.externalId)).map((o) => ({ status: o.status, stage: o.stage, refundedCents: o.refundedCents, tracking: o.tracking, firstName: o.firstName, lastName: o.lastName }));
    }
    const who = { firstName: "Test", lastName: "Buyer" };

    it("WooCommerce", async () => {
      const woo = await startFakeWoo({ orders: [wooOrder(1, "a@example.com", { status: "processing" }), wooOrder(2, "a@example.com", tracked), wooOrder(3, "a@example.com", { status: "partial-shipped" }), wooOrder(4, "a@example.com", { status: "delivered" })] });
      stops.push(woo.stop);
      expect(await read("woocommerce", woo.url, WOO_KEY, WOO_SECRET)).toEqual([
        { status: "processing", stage: "none", refundedCents: 0, tracking: undefined, ...who },
        { status: "completed", stage: "shipped", refundedCents: 0, tracking: { number: "JD0001", url: "https://track.example.com/JD0001", carrier: "dhl" }, ...who },
        { status: "completed", stage: "shipped", refundedCents: 0, tracking: undefined, ...who },
        { status: "completed", stage: "delivered", refundedCents: 0, tracking: undefined, ...who },
      ]);
      expect(woo.state.requests.find((r) => r.includes("/orders"))).toMatch(/refunds.*meta_data|meta_data.*refunds/);
    });

    it("Shopify, by copy and by webhook", async () => {
      const parcel = (displayStatus: string) => ({ displayStatus, deliveredAt: null, trackingInfo: [{ number: "1Z9", url: "https://ups.example.com/1Z9", company: "UPS" }] });
      const shop = await startFakeShopify({
        orders: [
          shopifyOrder(1, "a@example.com", { displayFulfillmentStatus: "UNFULFILLED", fulfillments: [], totalRefundedSet: { shopMoney: { amount: "0.0" } } }),
          shopifyOrder(2, "a@example.com", { displayFulfillmentStatus: "PARTIALLY_FULFILLED", fulfillments: [parcel("IN_TRANSIT")] }),
          shopifyOrder(3, "a@example.com", { displayFulfillmentStatus: "FULFILLED", fulfillments: [parcel("DELIVERED"), parcel("CANCELED")], totalRefundedSet: { shopMoney: { amount: "5.0" } } }),
          shopifyOrder(4, "a@example.com", { displayFulfillmentStatus: "FULFILLED", fulfillments: [parcel("DELIVERED"), parcel("IN_TRANSIT")] }),
          shopifyOrder(5, "a@example.com", { displayFulfillmentStatus: "PARTIALLY_FULFILLED", fulfillments: [parcel("DELIVERED")] }),
        ],
      });
      stops.push(shop.stop);
      const seen = await read("shopify", shop.url, SHOPIFY_ID, SHOPIFY_SECRET);
      expect(seen.map((o) => o.stage)).toEqual(["none", "shipped", "delivered", "shipped", "shipped"]);
      expect(seen[0]).toMatchObject({ refundedCents: 0 });
      expect(seen[1].tracking).toEqual({ number: "1Z9", url: "https://ups.example.com/1Z9", carrier: "UPS" });
      expect(seen[2]).toMatchObject({ status: "processing", refundedCents: 500 });

      const keys = { url: "https://tea.myshopify.com", key: SHOPIFY_ID, secret: SHOPIFY_SECRET };
      const hook = (over: Record<string, unknown>) => {
        const headers = new Headers({ "x-shopify-topic": "orders/updated", "x-shopify-shop-domain": "tea.myshopify.com" });
        const c = shopConnector("shopify").webhooks!.parse(headers, { id: 9, name: "#1009", created_at: "2026-11-20T10:00:00Z", total_price: "25.00", currency: "USD", financial_status: "paid", email: "a@example.com", line_items: [], customer: { first_name: "Test", last_name: "Buyer" }, ...over }, keys);
        return (c as { item: ShopOrder }).item;
      };
      expect(hook({ fulfillment_status: null, fulfillments: [], refunds: [] })).toMatchObject({ stage: "none", refundedCents: 0, ...who });
      const sent = { status: "success", tracking_number: "1Z9", tracking_url: "https://ups.example.com/1Z9", tracking_company: "UPS" };
      expect(hook({ fulfillment_status: "fulfilled", fulfillments: [sent] })).toMatchObject({ stage: "shipped", tracking: { number: "1Z9", url: "https://ups.example.com/1Z9", carrier: "UPS" } });
      expect(hook({ fulfillment_status: "fulfilled", fulfillments: [{ ...sent, shipment_status: "delivered" }, { status: "cancelled" }] })).toMatchObject({ stage: "delivered" });
      expect(hook({ financial_status: "partially_refunded", refunds: [{ transactions: [{ kind: "refund", status: "success", amount: "5.00" }, { kind: "refund", status: "failure", amount: "5.00" }] }] })).toMatchObject({ status: "processing", refundedCents: 500 });
    });

    it("Vendure", async () => {
      const customer = { emailAddress: "a@example.com", firstName: "Test", lastName: "Buyer" };
      const shop = await startFakeVendure({
        orders: [
          vendureOrder(1, "a@example.com", { customer, fulfillments: null, payments: [] }),
          vendureOrder(2, "a@example.com", { state: "PartiallyShipped", fulfillments: [{ state: "Shipped", method: "Post", trackingCode: "RR1" }] }),
          vendureOrder(3, "a@example.com", { state: "Delivered", payments: [{ refunds: [{ state: "Settled", total: 500 }, { state: "Failed", total: 900 }] }] }),
          vendureOrder(4, "a@example.com", { state: "Cancelled", payments: [{ refunds: [{ state: "Settled", total: 2500 }] }] }),
        ],
      });
      stops.push(shop.stop);
      const seen = await read("vendure", `${shop.url}/admin-api`, "", VENDURE_KEY);
      expect(seen[0]).toMatchObject({ status: "processing", stage: "none", refundedCents: 0, ...who });
      expect(seen[1]).toMatchObject({ status: "processing", stage: "shipped", tracking: { number: "RR1", carrier: "Post" } });
      expect(seen[2]).toMatchObject({ status: "completed", stage: "delivered", refundedCents: 500 });
      expect(seen[3]).toMatchObject({ status: "cancelled", refundedCents: 2500 });
    });

    it("Medusa", async () => {
      const shop = await startFakeMedusa({
        orders: [
          medusaOrder(1, "a@example.com", { fulfillment_status: "fulfilled", shipping_address: { first_name: "Test", last_name: "Buyer" } }),
          medusaOrder(2, "a@example.com", { fulfillment_status: "partially_shipped", fulfillments: [{ labels: [{ tracking_number: "M1", tracking_url: "https://post.example.com/M1" }] }] }),
          medusaOrder(3, "a@example.com", { fulfillment_status: "delivered", payment_status: "partially_refunded", payment_collections: [{ refunded_amount: 5 }] }),
          medusaOrder(4, "a@example.com", { payment_status: "refunded" }),
        ],
      });
      stops.push(shop.stop);
      const seen = await read("medusa", shop.url, "", MEDUSA_KEY);
      expect(seen[0]).toMatchObject({ stage: "none", refundedCents: 0, ...who });
      expect(seen[1]).toMatchObject({ stage: "shipped", tracking: { number: "M1", url: "https://post.example.com/M1" } });
      expect(seen[2]).toMatchObject({ stage: "delivered", refundedCents: 500 });
      expect(seen[3]).toMatchObject({ status: "refunded", refundedCents: 2500 });
    });

    it("a shop that marks an order as sent starts the flow", async () => {
      await makeContact({ email: "ana@example.com" });
      const woo = await startFakeWoo({ orders: [fresh(1, "ana@example.com")] });
      stops.push(woo.stop);
      expect(await connectShop({ url: woo.url, key: WOO_KEY, secret: WOO_SECRET })).toEqual({ ok: true });
      const f = await live({ type: "order_shipped" });
      expect(await syncShop()).toMatchObject({ ok: true });
      woo.state.orders[0] = fresh(1, "ana@example.com", { status: "completed", date_modified_gmt: gmt(0) });
      expect(await syncShop()).toMatchObject({ ok: true });
      await go(f);
      expect(subjects()).toEqual(["Order 1001"]);
    });
  });

  describe("what the messages say", () => {
    beforeEach(() => makeContact({ email: "ana@example.com" }));
    const text = (html: string) => html.replace(/<style[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

    it("fills the order fields, and the tracking link as a whole link", async () => {
      const f = await live(
        { type: "order_shipped" },
        {
          subject: "{{order_number}} {{order_total}}",
          blocks: [
            { id: "a", type: "text", text: "Placed {{order_date}}, parcel {{tracking_number|none}} with {{carrier|the post}}" },
            { id: "b", type: "button", label: "Follow it", href: "{{tracking_url}}" },
            { id: "c", type: "button", label: "Fallback", href: "{{tracking_url|https://shop.example.com/orders}}" },
          ],
        },
      );
      await storeOrder(fresh(1, "ana@example.com"));
      await storeOrder(fresh(1, "ana@example.com", { status: "completed", ...tracked }));
      await storeOrder(fresh(2, "ana@example.com"));
      await storeOrder(fresh(2, "ana@example.com", { status: "completed" }));
      await go(f);
      const of = (n: string) => smtp.messages.find((m) => m.subject === `${n} €25.00`)!;
      expect(text(of("1001").html)).toMatch(/Placed \d+ \w+ \d{4}, parcel JD0001 with dhl/);
      expect(text(of("1001").html)).toContain("Follow it");
      expect(of("1001").html).not.toContain("tracking_url");
      // The shop gave no tracking link: the button goes, the one with an address of its own stays.
      expect(text(of("1002").html)).toContain("parcel none with the post");
      expect(text(of("1002").html)).not.toContain("Follow it");
      expect(text(of("1002").html)).toContain("Fallback");
    });

    it("shows the items, their pictures and the total", async () => {
      await storeProduct(wooProduct(1));
      const f = await live({ type: "order_placed", every: true }, { blocks: [{ id: "o", type: "order" }] });
      await storeOrder(fresh(1, "ana@example.com", { total: "41.50", line_items: [{ product_id: 1, name: "Tea 1", sku: "tea-1", quantity: 2, total: "25.00" }, { product_id: 99, name: "Cup <b>", quantity: 1, total: "16.50" }] }));
      await go(f);
      const { html } = smtp.messages[0];
      expect(html).toContain("https://shop.example.com/tea-1.jpg");
      expect(text(html)).toContain("Tea 1");
      expect(text(html)).toContain("2 ×");
      expect(text(html)).toContain("€25.00");
      expect(text(html)).toContain("€16.50");
      expect(text(html)).toContain("€41.50");
      expect(html).not.toContain("Cup <b>");
    });

    it("previews and tests show a sample order", async () => {
      const f = await live({ type: "order_placed", every: true }, { blocks: [{ id: "o", type: "order" }, { id: "t", type: "button", label: "Follow", href: "{{tracking_url}}" }] });
      const s = f.steps[0];
      if (s.type !== "email") throw new Error("no email");
      expect(text(await campaignHtml((await getCampaign(s.campaignId))!))).toMatch(/Product 1.*Total/);
      await sendTest(s.campaignId, "me@example.com");
      expect(smtp.messages[0].subject).toBe("[Test] Order 1001");
      expect(smtp.messages[0].html).not.toContain("{{");
    });

    it("works in a text message", async () => {
      const twilio = await startFakeTwilio();
      stops.push(twilio.stop);
      process.env.TWILIO_API_BASE = twilio.url;
      expect(await saveTextSettings({ accountSid: TWILIO_SID, authToken: TWILIO_TOKEN, smsFrom: "+15005550006", whatsappFrom: "" })).toEqual({ ok: true });
      const c = await makeContact({ email: "bo@example.com" });
      await setPhone(c.id, "+353861234567");
      await setChannelConsent(c.id, "sms", true);
      const f = await live({ type: "order_shipped" }, { steps: [{ type: "sms", text: "Order {{order_number}} is on its way: {{tracking_url|soon}}" }] });
      await storeOrder(fresh(1, "bo@example.com"));
      await storeOrder(fresh(1, "bo@example.com", { status: "completed", ...tracked }));
      // Noon UTC tomorrow: outside quiet hours.
      const noon = new Date(Date.now() + DAY * 3600_000);
      noon.setUTCHours(12, 0, 0, 0);
      await advanceFlows(noon);
      expect((await runs(f.id))[0].status).toBe("done");
      expect(twilio.state.messages.map((m) => m.Body)).toEqual(["Order 1001 is on its way: https://track.example.com/JD0001"]);
    });
  });
});
