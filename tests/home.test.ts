import { beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, contacts, flows, orders, predictions, sends, shops, socialPosts, suppressions } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { createCampaign } from "@/lib/campaigns/service";
import { audienceChange, comingUp, growth, homeSales, homeState, sendingHealth, suggestions, topFlows } from "@/lib/home";
import { topPredictions } from "@/lib/predictions/compute";

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);
const ahead = (days: number) => new Date(Date.now() + days * DAY);
const shop = () => db.insert(shops).values({ url: "https://shop.example.com", consumerKey: "ck", secret: "x", currency: "EUR" });
let n = 0;
const order = (extra: Partial<typeof orders.$inferInsert>) => {
  n += 1;
  return { externalId: String(n), number: String(n), email: "a@example.com", status: "completed", totalCents: 1000, currency: "EUR", placedAt: ago(1), ...extra };
};
async function flowWith(name: string, trigger: unknown, status = "live") {
  const [f] = await db.insert(flows).values({ name, trigger, status }).returning();
  const c = await createCampaign(`${name} email`);
  await db.update(campaigns).set({ flowId: f.id }).where(eq(campaigns.id, c.id));
  return { flow: f, campaign: c };
}
const sent = (campaignId: string, email: string, extra: Partial<typeof sends.$inferInsert> = {}) => ({ campaignId, email, status: "sent" as const, sentAt: ago(1), ...extra });

describe("home: what to show", () => {
  beforeEach(resetDb);
  it("starts with the first steps, and shows the shop's sales beside them", async () => {
    expect(await homeState()).toEqual({ started: false, figures: false });
    await shop();
    await db.insert(orders).values(order({}));
    expect(await homeState()).toEqual({ started: false, figures: true });
  });
  it("keeps the figures when the only flow that sent is paused", async () => {
    const { campaign } = await flowWith("Welcome", { type: "subscribed" }, "paused");
    await db.update(campaigns).set({ status: "draft" }).where(eq(campaigns.id, campaign.id));
    expect((await homeState()).started).toBe(false);
    await db.insert(sends).values(sent(campaign.id, "a@example.com"));
    expect(await homeState()).toEqual({ started: true, figures: true });
  });
});

describe("home: sales", () => {
  beforeEach(async () => {
    await resetDb();
    n = 0;
  });

  it("splits what emails earned into flows and campaigns, and compares with the period before", async () => {
    await shop();
    const camp = await createCampaign("Winter teas");
    const { campaign: flowMail } = await flowWith("Welcome", { type: "subscribed" });
    await db.insert(sends).values([
      sent(camp.id, "a@example.com"),
      sent(camp.id, "b@example.com"),
      sent(flowMail.id, "c@example.com"),
      sent(flowMail.id, "d@example.com", { status: "bounced" }),
      sent(camp.id, "e@example.com", { sentAt: ago(10) }), // the period before
      sent(camp.id, "f@example.com", { status: "failed", sentAt: null }),
    ]);
    await db.insert(orders).values([
      order({ campaignId: camp.id, totalCents: 3000 }),
      order({ campaignId: flowMail.id, totalCents: 5000, placedAt: ago(2) }),
      order({ totalCents: 7000 }), // the shop, not credited
      order({ campaignId: camp.id, totalCents: 9900, status: "refunded" }),
      order({ campaignId: camp.id, totalCents: 9900, currency: "USD" }),
      order({ campaignId: camp.id, totalCents: 2000, placedAt: ago(10) }), // the period before
    ]);

    const s = await homeSales(7);
    expect(s.shop).toBe(true);
    expect(s.currency).toBe("EUR");
    expect(s.days).toHaveLength(7);
    expect(s.now).toEqual({ earnedCents: 8000, orders: 2, sent: 4, storeCents: 15000 });
    expect(s.before).toEqual({ earnedCents: 2000, orders: 1, sent: 1, storeCents: 2000 });
    expect(s.split).toEqual({ flows: { earnedCents: 5000, orders: 1, sent: 2 }, campaigns: { earnedCents: 3000, orders: 1, sent: 2 } });
    expect(s.mill.reduce((a, b) => a + b, 0)).toBe(8000);
    expect(s.store.reduce((a, b) => a + b, 0)).toBe(15000);
    expect(s.orders.reduce((a, b) => a + b, 0)).toBe(2);
    expect(s.sent.reduce((a, b) => a + b, 0)).toBe(4);

    const wide = await homeSales(30);
    expect(wide.now.earnedCents).toBe(10000);
    expect(wide.days).toHaveLength(30);
  });

  it("says there is no shop, and is zero", async () => {
    const s = await homeSales(30);
    expect(s.shop).toBe(false);
    expect(s.now).toEqual({ earnedCents: 0, orders: 0, sent: 0, storeCents: 0 });
  });

  it("lists the flows that sent or earned, best first", async () => {
    await shop();
    const a = await flowWith("Welcome", { type: "subscribed" });
    const b = await flowWith("Cart", { type: "cart_abandoned", hours: 4 }, "paused");
    await flowWith("Quiet", { type: "order_placed" });
    await db.insert(sends).values([sent(a.campaign.id, "a@example.com", { firstClickedAt: ago(1) }), sent(a.campaign.id, "b@example.com"), sent(b.campaign.id, "c@example.com"), sent(b.campaign.id, "d@example.com", { sentAt: ago(40) })]);
    await db.insert(orders).values([order({ campaignId: b.campaign.id, totalCents: 4000 })]);

    expect(await topFlows(30)).toEqual([
      { id: b.flow.id, name: "Cart", status: "paused", sent: 1, clicked: 0, orders: 1, earnedCents: 4000 },
      { id: a.flow.id, name: "Welcome", status: "live", sent: 2, clicked: 1, orders: 0, earnedCents: 0 },
    ]);
  });
});

describe("home: audience", () => {
  beforeEach(resetDb);

  it("counts who joined and who left, now and per week", async () => {
    await makeContact({ email: "new@example.com" });
    const old = await makeContact({ email: "old@example.com" });
    await db.update(contacts).set({ createdAt: ago(60) }).where(eq(contacts.id, old.id));
    const pending = await makeContact({ email: "pending@example.com" });
    await db.update(contacts).set({ status: "pending" }).where(eq(contacts.id, pending.id));
    const gone = await makeContact({ email: "gone@example.com" });
    await db.update(contacts).set({ status: "unsubscribed", createdAt: ago(60) }).where(eq(contacts.id, gone.id));
    await db.insert(suppressions).values({ email: "gone@example.com", reason: "unsubscribed" });

    const a = await audienceChange(30);
    expect(a).toMatchObject({ subscribed: 2, joined: 1, left: 1 });
    expect(a.daily).toHaveLength(30);
    expect(a.daily.at(-1)).toBe(2);

    const g = await growth(12);
    expect(g).toHaveLength(12);
    expect(g.reduce((s, w) => s + w.joined, 0)).toBe(3); // new, old (60 days ago) and gone; not pending
    expect(g.at(-1)).toMatchObject({ joined: 1, left: 1 });
  });
});

describe("home: sending health", () => {
  beforeEach(resetDb);

  it("works out delivered, bounced and spam shares, and finds people who never open", async () => {
    const c = await createCampaign("News");
    const sleeper = await makeContact({ email: "sleeper@example.com" });
    const reader = await makeContact({ email: "reader@example.com" });
    const rows = [];
    for (let i = 0; i < 3; i++) {
      const camp = i ? await createCampaign(`News ${i}`) : c;
      rows.push(sent(camp.id, "sleeper@example.com", { contactId: sleeper.id, sentAt: ago(20 + i) }));
      rows.push(sent(camp.id, "reader@example.com", { contactId: reader.id, sentAt: ago(20 + i), firstOpenedAt: i === 0 ? ago(19) : null }));
    }
    rows.push(sent(c.id, "x@example.com", { status: "bounced" }), sent(c.id, "y@example.com", { status: "complained" }), sent(c.id, "z@example.com"), sent(c.id, "w@example.com"));
    await db.insert(sends).values(rows);

    expect(await sendingHealth(30)).toEqual({ sent: 10, delivered: 9, bounced: 1, complained: 1, sleepers: 1 });
    expect(await sendingHealth(7)).toEqual({ sent: 4, delivered: 3, bounced: 1, complained: 1, sleepers: 1 });
  });
});

describe("home: text campaigns are not emails", () => {
  beforeEach(resetDb);

  it("leaves SMS and WhatsApp sends out of emails sent, sending health and sleepers", async () => {
    await shop();
    const sms = await createCampaign("Flash sale");
    await db.update(campaigns).set({ channel: "sms" }).where(eq(campaigns.id, sms.id));
    const person = await makeContact({ email: "texted@example.com" });
    const { campaign: flowSms } = await flowWith("Texts", { type: "subscribed" });
    await db.update(campaigns).set({ channel: "whatsapp" }).where(eq(campaigns.id, flowSms.id));
    for (let i = 0; i < 3; i++) await db.insert(sends).values(sent((await createCampaign(`T${i}`)).id, person.email, { contactId: person.id }));
    await db.update(campaigns).set({ channel: "sms" }).where(sql`name like 'T%'`);
    await db.insert(sends).values([sent(sms.id, "a@example.com", { status: "bounced" }), sent(flowSms.id, "b@example.com")]);

    expect((await homeSales(7)).now.sent).toBe(0);
    expect((await homeSales(7)).split).toEqual({ flows: { earnedCents: 0, orders: 0, sent: 0 }, campaigns: { earnedCents: 0, orders: 0, sent: 0 } });
    expect(await topFlows(7)).toEqual([]);
    expect(await sendingHealth(7)).toEqual({ sent: 0, delivered: 0, bounced: 0, complained: 0, sleepers: 0 });
    expect((await suggestions()).map((s) => s.key)).not.toContain("sleepers");
  });
});

describe("home: coming up and suggestions", () => {
  beforeEach(resetDb);

  it("lists scheduled campaigns and social posts in the next 14 days, soonest first", async () => {
    const soon = await createCampaign("Soon");
    const later = await createCampaign("Later");
    const far = await createCampaign("Far");
    await db.update(campaigns).set({ status: "scheduled", scheduledAt: ahead(3) }).where(eq(campaigns.id, soon.id));
    await db.update(campaigns).set({ status: "scheduled", scheduledAt: ahead(20) }).where(eq(campaigns.id, far.id));
    await db.update(campaigns).set({ status: "draft", scheduledAt: ahead(2) }).where(eq(campaigns.id, later.id));
    const [post] = await db.insert(socialPosts).values({ text: "New teas are in, come and see them", status: "scheduled", scheduledAt: ahead(1) }).returning();
    await db.insert(socialPosts).values({ text: "Draft", status: "draft", scheduledAt: ahead(1) });

    const up = await comingUp();
    expect(up.map((u) => [u.kind, u.id])).toEqual([
      ["social", post.id],
      ["campaign", soon.id],
    ]);
    expect(up[1].name).toBe("Soon");
  });

  it("suggests each missing flow until it is live, and stops writing to sleepers", async () => {
    expect((await suggestions()).map((s) => s.key)).toEqual(["welcome"]);

    await shop();
    const lost = await makeContact({ email: "lost@example.com" });
    await db.insert(predictions).values({ contactId: lost.id, orders: 2, avgOrderCents: 2000, gapDays: 30, lastOrderAt: ago(200), nextOrderAt: ago(170), risk: "high", expectedCents: 0, computedAt: new Date() });
    expect((await suggestions()).map((s) => s.key)).toEqual(["welcome", "cart", "winback"]);

    await flowWith("Welcome", { type: "subscribed" });
    await flowWith("Cart", { type: "cart_abandoned", hours: 4 }, "paused");
    await flowWith("Win back", { type: "no_order", days: 90 });
    expect((await suggestions()).map((s) => s.key)).toEqual(["cart"]);

    const sleeper = await makeContact({ email: "sleeper@example.com" });
    for (let i = 0; i < 3; i++) await db.insert(sends).values(sent((await createCampaign(`N${i}`)).id, sleeper.email, { contactId: sleeper.id }));
    const s = await suggestions();
    expect(s.map((x) => x.key)).toEqual(["cart", "sleepers"]);
    expect(s[1].title).toContain("1 person");
  });
});

describe("predictions panel", () => {
  beforeEach(resetDb);

  it("lists the contacts expected to spend most", async () => {
    await shop();
    const mk = async (email: string, expectedCents: number, risk: string) => {
      const c = await makeContact({ email, firstName: email.split("@")[0], lastName: null });
      await db.insert(predictions).values({ contactId: c.id, orders: 2, avgOrderCents: 2000, gapDays: 30, lastOrderAt: ago(10), nextOrderAt: ahead(20), risk, expectedCents, computedAt: new Date() });
    };
    await mk("small@example.com", 1000, "low");
    await mk("big@example.com", 9000, "medium");
    await mk("mid@example.com", 5000, "high");
    const top = await topPredictions(2);
    expect(top.map((t) => [t.name, t.expectedCents, t.risk, t.currency])).toEqual([
      ["big", 9000, "medium", "EUR"],
      ["mid", 5000, "high", "EUR"],
    ]);
    expect(top[0].email).toBe("big@example.com");
  });
});
