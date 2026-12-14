import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { events, messages, orders, sends, shops } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { createCampaign } from "@/lib/campaigns/service";
import { report } from "@/lib/reports";
import { deliveryByProvider } from "@/lib/campaigns/delivery";

const ago = (days: number) => new Date(Date.now() - days * 86_400_000);

describe("reports", () => {
  beforeEach(resetDb);

  it("adds up the window's emails, unsubscribes, new subscribers, texts and credited sales", async () => {
    await db.insert(shops).values({ url: "https://shop.example.com", consumerKey: "ck", secret: "x", currency: "EUR" });
    const a = await makeContact({ email: "a@example.com" });
    const c = await createCampaign("Winter teas");
    const old = await createCampaign("Last summer");
    const row = (email: string, extra: Partial<typeof sends.$inferInsert>) => ({ campaignId: c.id, email, status: "sent" as const, sentAt: ago(1), ...extra });
    const [first] = await db
      .insert(sends)
      .values([row("a@example.com", { contactId: a.id, firstOpenedAt: ago(1), firstClickedAt: ago(1) }), row("b@example.com", { firstOpenedAt: ago(1) }), row("c@example.com", { status: "bounced" }), row("d@example.com", { status: "failed", sentAt: null })])
      .returning();
    await db.insert(sends).values({ campaignId: old.id, email: "a@example.com", status: "sent", sentAt: ago(120), firstOpenedAt: ago(120) });
    await db.insert(events).values({ campaignId: c.id, sendId: first.id, kind: "unsubscribe" });
    const order = (n: number, extra: Partial<typeof orders.$inferInsert>) => ({ externalId: String(n), number: String(n), email: "a@example.com", contactId: a.id, status: "completed", totalCents: 2500, currency: "EUR", placedAt: ago(1), campaignId: c.id, ...extra });
    await db.insert(orders).values([order(1, {}), order(2, { status: "refunded" }), order(3, { campaignId: null }), order(4, { currency: "USD" }), order(5, { placedAt: ago(100), campaignId: old.id })]);
    await db.insert(messages).values([
      { channel: "sms", to: "+353861234567", body: "x", status: "sent" },
      { channel: "sms", to: "+353861234568", body: "x", status: "failed" },
      { channel: "push", to: "1 browser", body: "x", status: "sent" },
    ]);

    const r = await report(30);
    expect(r).toMatchObject({ sent: 3, delivered: 2, bounced: 1, opened: 2, clicked: 1, unsubscribed: 1, newSubscribers: 1, orders: 1, revenueCents: 2500, currency: "EUR", texts: { sms: 1, whatsapp: 0, push: 1 } });
    expect(r.top).toEqual([{ id: c.id, name: "Winter teas", flow: false, sent: 3, opened: 2, clicked: 1, orders: 1, revenueCents: 2500 }]);
    expect(r.daily).toHaveLength(30);
    expect(r.daily.reduce((n, d) => n + d.sent, 0)).toBe(3);

    const wide = await report(90);
    expect(wide.top.map((t) => t.name)).toEqual(["Winter teas"]); // 120 days ago is outside 90 too
    expect(wide.daily).toHaveLength(90);
  });

  it("every card counts the same whole days", async () => {
    const c = await createCampaign("Edge");
    // Thirty days ago to the minute: part of no whole day of the last thirty.
    await db.insert(sends).values({ campaignId: c.id, email: "a@gmail.com", status: "sent", sentAt: new Date(ago(30).getTime() + 5000) });
    const r = await report(30);
    expect([r.sent, r.funnel.sent, r.daily.reduce((n, d) => n + d.sent, 0)]).toEqual([0, 0, 0]);
    expect(await deliveryByProvider(30)).toEqual([]);
  });

  it("is all zeros for a new installation", async () => {
    expect(await report(30)).toMatchObject({ sent: 0, opened: 0, orders: 0, revenueCents: 0, top: [], texts: { sms: 0, whatsapp: 0, push: 0 } });
  });
});
