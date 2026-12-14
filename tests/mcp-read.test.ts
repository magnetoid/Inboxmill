import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { eq } from "drizzle-orm";
import { agentActions, settings } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact, makeContacts } from "./helpers/factory";
import { startFakeSmtp } from "./helpers/smtp";
import { call, connect, rawPost } from "./helpers/mcp";
import { createKey, revokeKey } from "@/lib/mcp/keys";
import { allow, resetRateLimit } from "@/lib/mcp/rate-limit";
import { saveProvider } from "@/lib/providers";
import { createCampaign, updateCampaign } from "@/lib/campaigns/service";
import { runCampaign, startCampaign } from "@/lib/campaigns/send";
import { stopBoss } from "@/lib/queue";

const READ_TOOLS = ["get_overview", "search_contacts", "get_contact", "list_tags", "list_fields", "list_filters", "count_filter", "list_campaigns", "get_campaign", "preview_campaign", "get_campaign_report", "get_shop_overview", "list_products", "list_orders", "check_campaign", "get_delivery_report", "get_sales_report", "get_product_report", "get_customer_value"];
const LEAK = /syntax|relation|drizzle|select |postgres|stack/i;

describe("MCP endpoint", () => {
  let secret: string;
  let keyId: string;
  let smtp: Awaited<ReturnType<typeof startFakeSmtp>> | undefined;
  beforeEach(async () => {
    await resetDb();
    resetRateLimit();
    const k = await createKey({ name: "Reader", access: "read" });
    secret = k.secret;
    keyId = k.key.id;
  });
  afterEach(() => smtp?.stop());
  afterAll(stopBoss);

  it("turns away anyone without a working key, saying nothing more", async () => {
    const wrong = secret.slice(0, -1) + (secret.at(-1) === "A" ? "B" : "A");
    const other = await createKey({ name: "Old", access: "read" });
    await revokeKey(other.key.id);
    for (const headers of [{} as Record<string, string>, { authorization: `Bearer ${wrong}` }, { authorization: `Bearer ${other.secret}` }, { authorization: secret }, { authorization: "Basic abc" }]) {
      const res = await rawPost(headers);
      expect(res.status).toBe(401);
      expect(await res.text()).toBe('{"error":"Unauthorized"}');
    }
    expect((await rawPost({ authorization: `Bearer ${secret}` })).status).toBe(200);
  });

  it("offers the read tools", async () => {
    const client = await connect(secret);
    const names = (await client.listTools()).tools.map((t) => t.name);
    for (const n of READ_TOOLS) expect(names).toContain(n);
    for (const t of (await client.listTools()).tools) expect(t.description?.length).toBeGreaterThan(10);
  });

  it("says what to fix before a campaign goes out, and how mail services treat the emails", async () => {
    const c = await updateCampaign((await createCampaign("Tea")).id, { subject: "Hi", blocks: [{ id: "t", type: "text", text: "Hello" }] });
    await db.delete(settings).where(eq(settings.key, "brand"));
    const client = await connect(secret);
    const r = await call(client, "check_campaign", { campaign_id: c.id });
    expect(r.data).toMatchObject({ can_be_sent: false, broken_links: [] });
    expect(r.data.findings[0]).toMatchObject({ level: "must fix", what: expect.stringContaining("postal address") });
    expect((await call(client, "get_delivery_report", { days: 90 })).ok).toBe(true);
    expect((await call(client, "get_sales_report", { days: 365 })).data).toMatchObject({ days: 365, all: { orders: expect.any(Number) }, flows: expect.any(Array), forms: expect.any(Array) });
    expect((await call(client, "get_product_report")).data).toMatchObject({ days: 30, products: expect.any(Array), first_purchases: { by_first_product: expect.any(Array) } });
    expect((await call(client, "get_customer_value")).data).toMatchObject({ customers: expect.any(Number), by_quarter_of_first_order: expect.any(Array) });
    expect((await call(client, "get_sales_report", { days: 5000 })).ok).toBe(false);
  });

  it("finds and reads contacts", async () => {
    const ana = await makeContact({ email: "ana@example.com", firstName: "Ana", tags: ["vip"], fields: { country: "IE" } });
    await makeContacts(3);
    const client = await connect(secret);
    const found = await call(client, "search_contacts", { query: "ana" });
    expect(found.ok).toBe(true);
    expect(found.data.total).toBe(1);
    expect(found.data.contacts[0]).toMatchObject({ id: ana.id, email: "ana@example.com", first_name: "Ana", status: "subscribed", tags: ["vip"], fields: { country: "IE" } });
    const vips = await call(client, "search_contacts", { filter: { version: 1, match: "all", conditions: [{ type: "tag", op: "has", tag: "vip" }] } });
    expect(vips.data.total).toBe(1);
    expect((await call(client, "get_contact", { id: ana.id })).data.email).toBe("ana@example.com");
    const missing = await call(client, "get_contact", { id: "00000000-0000-4000-8000-000000000000" });
    expect(missing).toMatchObject({ ok: false, text: "No contact with that id." });
    expect((await call(client, "list_tags")).data.tags).toEqual(["vip"]);
    expect((await call(client, "list_fields")).data.fields).toEqual(["country"]);
    expect((await call(client, "get_overview")).data.audience).toMatchObject({ total: 4, subscribed: 4 });
    expect((await call(client, "count_filter", { filter: { version: 1, match: "all", conditions: [{ type: "tag", op: "has", tag: "vip" }] } })).data.people).toBe(1);
  });

  it("answers odd input in plain words", async () => {
    const client = await connect(secret);
    for (const [name, args] of [
      ["get_contact", { id: "x" }],
      ["search_contacts", { page: -1 }],
      ["search_contacts", { page: 10_000_000 }],
      ["search_contacts", { query: "x".repeat(100_000) }],
      ["count_filter", { filter: { nope: true } }],
      ["get_campaign", { id: "'; drop table contacts; --" }],
      ["no_such_tool", {}],
    ] as const) {
      const r = await call(client, name, args);
      expect(r.ok, name).toBe(false);
      expect(r.text.length, name).toBeGreaterThan(5);
      expect(r.text, name).not.toMatch(LEAK);
    }
    expect((await call(client, "count_filter", { filter: { nope: true } })).text).toBe("That is not a valid filter.");
  });

  it("reads campaigns and their reports", async () => {
    smtp = await startFakeSmtp();
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
    await makeContacts(3);
    const c = await createCampaign("Winter letter");
    await updateCampaign(c.id, { subject: "Hello {{first_name|there}}", blocks: [{ id: "t", type: "text", text: "Three new teas." }] });
    const client = await connect(secret);
    expect((await call(client, "preview_campaign", { id: c.id })).data.html).toContain("Three new teas.");
    await startCampaign(c.id);
    await runCampaign(c.id, { sleep: async () => {} });

    const list = await call(client, "list_campaigns", { status: "sent" });
    expect(list.data.campaigns).toHaveLength(1);
    expect(list.data.campaigns[0]).toMatchObject({ id: c.id, name: "Winter letter", status: "sent" });
    const one = await call(client, "get_campaign", { id: c.id });
    expect(one.data).toMatchObject({ subject: "Hello {{first_name|there}}", audience: "Everyone subscribed", numbers: { delivered: smtp.messages.length } });
    const report = await call(client, "get_campaign_report", { id: c.id, outcome: "sent" });
    expect(report.data.numbers.delivered).toBe(3);
    expect(report.data.recipients.total).toBe(3);
    expect(report.data.recipients.rows[0]).toHaveProperty("email");
  });

  it("records every call, also the refused ones", async () => {
    const client = await connect(secret);
    await call(client, "list_tags");
    await call(client, "get_contact", { id: "00000000-0000-4000-8000-000000000000" });
    const rows = await db.select().from(agentActions);
    expect(rows.map((r) => [r.tool, r.ok, r.keyId]).sort()).toEqual([
      ["get_contact", false, keyId],
      ["list_tags", true, keyId],
    ]);
    expect(rows.find((r) => r.tool === "get_contact")?.error).toBe("No contact with that id.");
  });

  it("slows a key down after 120 requests in a minute", async () => {
    const t0 = 1_000_000;
    for (let i = 0; i < 120; i++) expect(allow("k", t0 + i)).toBe(true);
    expect(allow("k", t0 + 500)).toBe(false);
    expect(allow("other", t0 + 500)).toBe(true);
    expect(allow("k", t0 + 60_001)).toBe(true);

    resetRateLimit();
    for (let i = 0; i < 120; i++) allow(keyId);
    const res = await rawPost({ authorization: `Bearer ${secret}` });
    expect(res.status).toBe(429);
  });
  it("does not pass the mail provider's own error text to an agent", async () => {
    smtp = await startFakeSmtp({ rejectRecipients: ["person-x@example.com"] });
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
    await makeContact({ email: "person-x@example.com" });
    const c = await updateCampaign((await createCampaign("Bounce")).id, { subject: "Hi" });
    await startCampaign(c.id);
    await runCampaign(c.id, { sleep: async () => {} });
    const { db: d } = await import("@/db");
    const { campaigns: cs } = await import("@/db/schema");
    const { eq: is } = await import("drizzle-orm");
    await d.update(cs).set({ status: "paused", pauseReason: "Your mail provider refused to send: 535 5.7.8 smtp-relay.internal.example auth failed for acct 4471" }).where(is(cs.id, c.id));
    const client = await connect(secret);
    const report = await call(client, "get_campaign_report", { id: c.id });
    expect(report.ok).toBe(true);
    expect(report.data.recipients.rows).toHaveLength(1);
    // Not a bare /550/: a random campaign id can contain those digits.
    expect(report.text).not.toMatch(/Mailbox unavailable|\b550 /);
    const one = await call(client, "get_campaign", { id: c.id });
    // Not bare digits: a random campaign id can contain them.
    expect(one.text).not.toMatch(/smtp-relay|acct 4471|\b535 /);
    expect(one.data.pause_reason).toBe("Sending stopped because of a problem. The owner can see the details in Inboxmill.");
  });

  it("lets an agent read shop numbers, products and orders, and never the shop's keys", async () => {
    const { shops } = await import("@/db/schema");
    const { storeOrder, storeProduct } = await import("@/lib/shop/sync");
    const { wooOrder, wooProduct } = await import("./helpers/woo");
    const { encryptSecret } = await import("@/lib/crypto");
    const client = await connect(secret);
    expect((await call(client, "get_shop_overview")).data).toMatchObject({ connected: false });
    await db.insert(shops).values({ url: "https://shop.example.com", consumerKey: "ck_visible_part", secret: encryptSecret("cs_hidden"), currency: "EUR" });
    const p = await makeContact({ email: "buyer@example.com" });
    await storeProduct(wooProduct(1));
    await storeProduct(wooProduct(2, { name: "Teapot" }));
    const recent = new Date(Date.now() - 86_400_000).toISOString().slice(0, 19);
    await storeOrder(wooOrder(1, "buyer@example.com", { date_created_gmt: recent }));
    await storeOrder(wooOrder(2, "stranger@example.com", { date_created_gmt: recent, status: "refunded" }));

    const o = await call(client, "get_shop_overview");
    expect(o.data).toMatchObject({ connected: true, shop: "https://shop.example.com", currency: "EUR", products: 2, last_30_days: { orders: 1, revenue: 25, orders_from_campaigns: 0 } });
    expect(o.text).not.toMatch(/ck_visible_part|cs_hidden|secret/i);
    expect((await call(client, "list_products", { query: "pot" })).data).toMatchObject({ total: 1, products: [{ id: "2", name: "Teapot", price: 12.5 }] });
    const mine = await call(client, "list_orders", { contact_id: p.id });
    expect(mine.data).toMatchObject({ total: 1, orders: [{ number: "1001", status: "completed", counts: true, total: 25, currency: "EUR", contact_id: p.id, items: [{ product_id: "1", name: "Tea 1", quantity: 2 }] }] });
    const all = await call(client, "list_orders");
    expect(all.data.total).toBe(2);
    expect(all.text).not.toContain("stranger@example.com"); // people who never subscribed stay out of an agent's sight
    expect((await call(client, "get_contact", { id: p.id })).data).toMatchObject({ orders: 1, spent: 25 });
    const who = await call(client, "search_contacts", { filter: { version: 1, match: "all", conditions: [{ type: "orders", op: "at_least", count: 1 }] } });
    expect(who.data.contacts.map((c: { email: string }) => c.email)).toEqual(["buyer@example.com"]);
    const bad = await call(client, "list_orders", { contact_id: "nope" });
    expect(bad.ok).toBe(false);
    expect(bad.text).not.toMatch(LEAK);
  });
});
