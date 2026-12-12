// Phase A1: the check before sending, kept test sends, UTM tags, which email earned an order, people who stopped reading, the delivery report.
import http from "node:http";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, contacts, events, links, orders, sends, settings, siteEvents, testSends, visitors } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact, makeContacts } from "./helpers/factory";
import { startFakeSmtp } from "./helpers/smtp";
import { saveProvider } from "@/lib/providers";
import { saveBrand } from "@/lib/email/brand";
import { createCampaign, sendTests, updateCampaign } from "@/lib/campaigns/service";
import { runCampaign, startCampaign } from "@/lib/campaigns/send";
import { saveSendingRules } from "@/lib/campaigns/timing";
import { countCampaignRecipients, countQuietLeftOut } from "@/lib/campaigns/audience";
import { recordClick, recordOpen } from "@/lib/campaigns/events";
import { brokenLinks, lastTests, NO_ADDRESS, preflight } from "@/lib/campaigns/preflight";
import { deliveryByProvider, usual } from "@/lib/campaigns/delivery";
import { campaignStats, funnel } from "@/lib/campaigns/stats";
import { campaignRevenue, flowRevenue, formRevenue } from "@/lib/shop/stats";
import { attribute } from "@/lib/shop/link";
import { saveTracking, tracking, withUtm } from "@/lib/tracking";
import { countWouldBeQuiet, quietCount, saveSunset, sunset, sweepQuiet, wakePeople } from "@/lib/contacts/quiet";
import { createFlow, setFlowStatus, updateFlow } from "@/lib/flows/service";
import { createForm } from "@/lib/site/forms";
import { pruneSiteEvents } from "@/lib/site/events";
import { stopBoss } from "@/lib/queue";

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);
const sleep = async () => {};
const footer = "Tea House\n1 Main Street, Dublin";
const noFooter = () => db.delete(settings).where(eq(settings.key, "brand"));

describe("safe sending", () => {
  let smtp: Awaited<ReturnType<typeof startFakeSmtp>> | undefined;
  beforeEach(resetDb);
  afterEach(async () => {
    await smtp?.stop();
    smtp = undefined;
    delete process.env.WEBHOOK_ALLOW_PRIVATE;
  });
  afterAll(stopBoss);

  async function provider() {
    smtp = await startFakeSmtp();
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "test-only", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
    return smtp;
  }
  const draft = async (patch: Parameters<typeof updateCampaign>[1] = {}) =>
    updateCampaign((await createCampaign("Winter teas")).id, { subject: "Hello", previewText: "New this week", blocks: [{ id: "t", type: "text", text: "See [teas](https://shop.example.com/teas)." }], ...patch });
  /** A sent email in the past, with what happened to it. */
  async function past(contact: { id: string; email: string }, campaignId: string, days: number, more: Partial<typeof sends.$inferInsert> = {}) {
    const [s] = await db.insert(sends).values({ campaignId, contactId: contact.id, email: contact.email, status: "sent", sentAt: ago(days), ...more }).returning();
    return s;
  }
  const order = async (contactId: string | null, placedAt: Date, cents = 1000) => {
    const [o] = await db.insert(orders).values({ externalId: crypto.randomUUID(), number: "1", contactId, email: "x@example.com", status: "completed", totalCents: cents, currency: "EUR", placedAt }).returning();
    await attribute([o.id]);
    return (await db.select().from(orders).where(eq(orders.id, o.id)))[0];
  };
  const event = (s: { id: string; campaignId: string }, kind: "open" | "click" | "auto_open", at: Date) => db.insert(events).values({ sendId: s.id, campaignId: s.campaignId, kind, createdAt: at });

  async function visit(contactId: string, at: Date, kind: "page_view" | "form_submit" = "page_view", formId: string | null = null) {
    const [v] = await db.insert(visitors).values({ id: crypto.randomUUID(), contactId }).returning();
    await db.insert(siteEvents).values({ visitorId: v.id, contactId, kind, formId, url: "https://shop.example.com/", createdAt: at });
  }

  describe("the check before sending", () => {
    const ids = async (c: Awaited<ReturnType<typeof draft>>) => (await preflight(c)).map((x) => x.id);

    it("holds a campaign back until there is a business name and address", async () => {
      await noFooter();
      await provider();
      await makeContact();
      const c = await draft();
      expect((await preflight(c)).find((x) => x.id === "address")?.level).toBe("stop");
      expect(await startCampaign(c.id)).toEqual({ ok: false, error: NO_ADDRESS });
      expect(await startCampaign(c.id, { at: new Date(Date.now() + DAY) })).toEqual({ ok: false, error: NO_ADDRESS });
      await saveBrand({ theme: {}, logo: "", footer });
      expect(await ids(c)).not.toContain("address");
      expect(await startCampaign(c.id)).toEqual({ ok: true, recipients: 1 });
    });

    it("holds a flow with an email back too, and not one without", async () => {
      await noFooter();
      await provider();
      const f = await createFlow({ name: "Welcome", trigger: { type: "subscribed" } });
      await updateFlow(f.id, { steps: [{ type: "wait", amount: 1, unit: "days" }] });
      expect(await setFlowStatus(f.id, "live")).toEqual({ ok: true });
      await setFlowStatus(f.id, "paused");
      const withEmail = await updateFlow(f.id, { steps: [{ type: "email" }] });
      const step = withEmail.steps[0] as { campaignId: string };
      await updateCampaign(step.campaignId, { subject: "Hi" });
      expect(await setFlowStatus(f.id, "live")).toEqual({ ok: false, error: NO_ADDRESS });
    });

    it("puts the address under pasted HTML, once", async () => {
      const mail = await provider();
      await saveBrand({ theme: {}, logo: "", footer });
      await makeContact();
      const a = await draft({ mode: "html", html: "<html><body><p>Hello</p></body></html>" });
      await startCampaign(a.id);
      await runCampaign(a.id, { sleep });
      expect(mail.messages[0].html).toContain("Tea House<br>1 Main Street, Dublin");
      const b = await draft({ mode: "html", html: "<html><body><p>Tea House<br/>\n1 Main Street, Dublin</p></body></html>" });
      await startCampaign(b.id);
      await runCampaign(b.id, { sleep });
      expect(mail.messages[1].html.match(/1 Main Street/g)).toHaveLength(1);
    });

    it("points at an empty preview text, pictures without a description, a huge email and no test", async () => {
      const c = await draft({ previewText: "", blocks: [{ id: "i", type: "image", src: "https://shop.example.com/a.png", alt: "", href: "" }, { id: "j", type: "image", src: "https://shop.example.com/b.png", alt: "A teapot", href: "" }] as never });
      const found = await preflight(c);
      expect(found.map((x) => x.id)).toEqual(expect.arrayContaining(["preview", "alt", "test"]));
      expect(found.find((x) => x.id === "alt")?.n).toBe(1);
      expect(found.every((x) => x.level === "look")).toBe(true);
      const big = await draft({ mode: "html", html: `<p>${"a".repeat(103 * 1024)}</p>` });
      expect(await ids(big)).toContain("size");
      const fine = await draft();
      expect(await ids(fine)).toEqual(["test"]);
    });

    it("asks for a warm-up when a new address writes to many, and not once it has one", async () => {
      await makeContacts(201);
      const c = await draft();
      expect(await ids(c)).toContain("warmup");
      await saveSendingRules({ limitHours: null, warmup: true });
      expect(await ids(c)).not.toContain("warmup");
    }, 60_000);

    it("says nothing about a text message", async () => {
      const c = await updateCampaign((await createCampaign("Text", "sms")).id, { text: "Hi" });
      expect(await preflight(c)).toEqual([]);
    });

    it("finds links that do not work, and gives others the benefit of the doubt", async () => {
      process.env.WEBHOOK_ALLOW_PRIVATE = "1";
      const asked: string[] = [];
      const server = http.createServer((q, r) => {
        asked.push(`${q.method} ${q.url}`);
        // This one answers HEAD with 404 although the page is there, as some servers do.
        const code = q.url === "/gone" ? 404 : q.url === "/head" ? (q.method === "HEAD" ? 404 : 200) : q.url === "/no-robots" ? 403 : q.url === "/down" ? 500 : 200;
        r.writeHead(code).end("x");
      });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      try {
        const c = await draft({ mode: "html", html: ["/ok", "/gone", "/head", "/no-robots", "/down", "/{{first_name}}"].map((p) => `<a href="${base}${p}">x</a>`).join("") });
        expect(await brokenLinks(c)).toEqual([`${base}/gone`]);
        expect(asked.some((x) => x.includes("first_name"))).toBe(false);
      } finally {
        await new Promise((r) => server.close(r));
      }
    });

    it("never asks an address inside the private network", async () => {
      let asked = 0;
      const server = http.createServer((_, r) => (asked++, r.writeHead(404).end()));
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      const c = await draft({ mode: "html", html: `<a href="http://127.0.0.1:${(server.address() as { port: number }).port}/x">x</a>` });
      expect(await brokenLinks(c)).toEqual([]);
      expect(asked).toBe(0);
      await new Promise((r) => server.close(r));
    });
  });

  it("keeps every test that was sent, also one that failed", async () => {
    const c = await draft();
    await sendTests(c.id, "me@example.com");
    const mail = await provider();
    await sendTests(c.id, "me@example.com, you@example.com");
    expect(mail.messages).toHaveLength(2);
    const all = await db.select().from(testSends).where(eq(testSends.campaignId, c.id));
    expect(all.map((x) => [x.sentTo, x.ok]).sort()).toEqual([["me@example.com", false], ["me@example.com", true], ["you@example.com", true]]);
    expect((await lastTests(c.id))[0]).toMatchObject({ ok: true });
    expect((await preflight(c)).map((x) => x.id)).not.toContain("test");
  });

  describe("UTM tags", () => {
    const on = { utm: true, source: "inboxmill", medium: "email", clickDays: 5, openDays: 0 };
    it("adds them, and leaves the rest of the address exactly as it was", () => {
      expect(withUtm("https://a.example/x?b=1&c=%20#top", "Winter teas: -20%!", on)).toBe("https://a.example/x?b=1&c=%20&utm_source=inboxmill&utm_medium=email&utm_campaign=winter-teas-20#top");
      expect(withUtm("https://a.example/", "Čajevi & šolje", on)).toBe("https://a.example/?utm_source=inboxmill&utm_medium=email&utm_campaign=cajevi-solje");
    });
    it("leaves a link alone that has its own tags or a signature, and every link when they are off", () => {
      for (const url of ["https://a.example/?utm_source=x", "https://a.example/?X-Amz-Signature=1", "https://a.example/?sig=1", "https://a.example/?token=1"]) expect(withUtm(url, "x", on)).toBe(url);
      expect(withUtm("https://a.example/", "x", { ...on, utm: false })).toBe("https://a.example/");
    });
    it("are on a click that is passed on, and not in the stored link", async () => {
      const c = await draft();
      const s = await past(await makeContact(), c.id, 0);
      const [l] = await db.insert(links).values({ campaignId: c.id, url: "https://shop.example.com/teas" }).returning();
      expect(await recordClick(s.id, l.id)).toContain("https://shop.example.com/teas?utm_source=inboxmill&utm_medium=email&utm_campaign=winter-teas");
      await saveTracking({ ...on, utm: false });
      expect(await recordClick(s.id, l.id)).toBe("https://shop.example.com/teas");
      expect((await db.select().from(links))[0].url).toBe("https://shop.example.com/teas");
    });
    it("settings are checked", async () => {
      expect(await tracking()).toEqual(on);
      for (const bad of [{ ...on, clickDays: 0 }, { ...on, clickDays: 31 }, { ...on, openDays: 6 }, { ...on, source: "" }, { ...on, source: "a b&c" }]) expect((await saveTracking(bad)).ok).toBe(false);
      expect((await saveTracking({ ...on, source: "tea_house", clickDays: 7 })).ok).toBe(true);
      expect((await tracking()).clickDays).toBe(7);
    });
  });

  describe("which email earned an order", () => {
    it("credits the last click within the days the owner chose, and remembers which email it was", async () => {
      const p = await makeContact();
      const c = await draft();
      const s = await past(p, c.id, 9);
      await event(s, "click", ago(8));
      expect(await order(p.id, ago(1))).toMatchObject({ campaignId: null, sendId: null, creditedBy: null });
      await saveTracking({ ...(await tracking()), clickDays: 10 });
      const o = await order(p.id, ago(1), 2500);
      expect(o).toMatchObject({ campaignId: c.id, sendId: s.id, creditedBy: "click" });
      expect((await campaignRevenue([c.id])).get(c.id)).toEqual({ orders: 1, revenueCents: 2500 });
    });

    it("credits an open only when the owner chose that, never an automatic one, and a click comes first", async () => {
      const p = await makeContact();
      const c = await draft();
      const other = await draft();
      const s = await past(p, c.id, 1);
      const later = await past(p, other.id, 1);
      await event(s, "open", ago(0.9));
      expect((await order(p.id, new Date())).campaignId).toBeNull();
      await saveTracking({ ...(await tracking()), openDays: 2 });
      expect(await order(p.id, new Date())).toMatchObject({ campaignId: c.id, sendId: s.id, creditedBy: "open" });
      await event(later, "auto_open", ago(0.5));
      expect((await order(p.id, new Date())).campaignId).toBe(c.id);
      await event(s, "click", ago(0.8));
      await event(later, "open", ago(0.1));
      expect(await order(p.id, new Date())).toMatchObject({ campaignId: c.id, creditedBy: "click" });
    });

    it("the funnel follows the email that was credited, however the days changed since", async () => {
      const p = await makeContact();
      const c = await draft();
      await saveTracking({ ...(await tracking()), clickDays: 20 });
      const s = await past(p, c.id, 16, { firstClickedAt: ago(15), firstOpenedAt: ago(15) });
      await past(p, c.id, 2, { firstClickedAt: ago(0), firstOpenedAt: ago(0), entryKey: "again" });
      await event(s, "click", ago(15));
      await order(p.id, ago(1));
      await saveTracking({ ...(await tracking()), clickDays: 1 });
      expect((await funnel({ campaignId: c.id })).ordered).toBe(1);
    });

    it("adds a flow's emails together, and counts a form's people from the day they signed up", async () => {
      const f = await createFlow({ name: "Welcome", trigger: { type: "subscribed" } });
      const g = await updateFlow(f.id, { steps: [{ type: "email" }, { type: "email" }] });
      const [a, b] = g.steps as { campaignId: string }[];
      const p = await makeContact();
      for (const [id, cents] of [[a.campaignId, 1000], [b.campaignId, 500]] as const) {
        const s = await past(p, id, 0);
        await event(s, "click", new Date(Date.now() - 1000));
        await order(p.id, new Date(), cents);
      }
      expect((await flowRevenue([f.id])).get(f.id)).toEqual({ orders: 2, revenueCents: 1500 });

      const formId = (await createForm({ name: "Popup", kind: "popup" })).id;
      await order(p.id, ago(5), 900);
      await visit(p.id, ago(3), "form_submit", formId);
      expect((await formRevenue([formId])).get(formId)).toEqual({ orders: 2, revenueCents: 1500 });
    });
  });

  describe("people who stopped reading", () => {
    /** Got `n` emails, the first one `from` days ago, the last one 10 days ago. */
    async function reader(from: number, n = 6) {
      const p = await makeContact();
      await db.update(contacts).set({ createdAt: ago(from + 1) }).where(eq(contacts.id, p.id));
      const list = [];
      for (let i = 0; i < n; i++) list.push(await past(p, (await draft()).id, from - ((from - 10) / Math.max(1, n - 1)) * i));
      return { ...p, sends: list };
    }
    const isQuiet = async (id: string) => !!(await db.select().from(contacts).where(eq(contacts.id, id)))[0].quietAt;

    it("is off until the owner turns it on, and then only touches people who did nothing for that long", async () => {
      const silent = await reader(200);
      const fresh = await reader(60);
      const few = await reader(200, 5);
      const opened = await reader(200);
      await event(opened.sends[4], "open", ago(20));
      const auto = await reader(200);
      await event(auto.sends[4], "auto_open", ago(20));
      const bought = await reader(200);
      await order(bought.id, ago(30));
      const visited = await reader(200);
      await visit(visited.id, ago(30));

      await sweepQuiet();
      expect(await quietCount()).toBe(0);
      expect(await sunset()).toEqual({ months: null });
      expect(await countWouldBeQuiet(6)).toBe(2);
      expect((await saveSunset({ months: 5 })).ok).toBe(false);
      expect((await saveSunset({ months: 6 })).ok).toBe(true);
      expect(await isQuiet(silent.id)).toBe(true);
      expect(await isQuiet(auto.id)).toBe(true);
      for (const p of [fresh, few, opened, bought, visited]) expect(await isQuiet(p.id)).toBe(false);
      expect((await db.select().from(contacts).where(eq(contacts.id, silent.id)))[0].status).toBe("subscribed");
    });

    it("leaves them out of campaigns, unless the campaign asks for them", async () => {
      const silent = await reader(200);
      await makeContact();
      await saveSunset({ months: 6 });
      expect(await countCampaignRecipients({ filter: null, channel: "email" })).toBe(1);
      expect(await countCampaignRecipients({ filter: { version: 1, match: "all", conditions: [{ type: "quiet", op: "is" }] }, channel: "email" })).toBe(1);
      expect(await countCampaignRecipients({ filter: { version: 1, match: "all", conditions: [{ type: "quiet", op: "is_not" }] }, channel: "email" })).toBe(1);
      expect(await isQuiet(silent.id)).toBe(true);
      // The owner is told how many that was, and the count for the rule does not drop to 0 because it already ran
      expect(await countQuietLeftOut({ filter: null, channel: "email" })).toBe(1);
      expect(await countQuietLeftOut({ filter: { version: 1, match: "all", conditions: [{ type: "quiet", op: "is" }] }, channel: "email" })).toBe(0);
      expect(await countQuietLeftOut({ filter: null, channel: "sms" })).toBe(0);
      expect(await countWouldBeQuiet(6)).toBe(1);
    });

    it("comes back at once with an open or a click, and with an order or a visit on the next round", async () => {
      const [a, b, c, d] = [await reader(200), await reader(200), await reader(200), await reader(200)];
      await saveSunset({ months: 6 });
      expect(await quietCount()).toBe(4);
      await recordOpen(a.sends[0].id);
      const [l] = await db.insert(links).values({ campaignId: b.sends[0].campaignId, url: "https://shop.example.com/" }).returning();
      await recordClick(b.sends[0].id, l.id);
      expect([await isQuiet(a.id), await isQuiet(b.id)]).toEqual([false, false]);
      await order(c.id, new Date());
      await visit(d.id, new Date());
      await wakePeople();
      expect(await quietCount()).toBe(0);
      // And the next night does not put them back.
      await sweepQuiet();
      expect(await quietCount()).toBe(0);
    });

    it("remembers a visit and a signup through a form after the nightly clean-up of old activity", async () => {
      const visited = await reader(330, 8);
      await visit(visited.id, ago(250));
      await visit(visited.id, ago(210));
      const silent = await reader(330, 8);
      await visit(silent.id, ago(320));
      const formId = (await createForm({ name: "Popup", kind: "popup" })).id;
      const p = await makeContact();
      await visit(p.id, ago(300), "form_submit", formId);
      await visit(p.id, ago(200), "form_submit", formId);
      await order(p.id, ago(310), 9999);
      await order(p.id, ago(250), 1000);
      await order(p.id, ago(5), 500);
      const earned = { orders: 2, revenueCents: 1500 };
      expect((await formRevenue([formId])).get(formId)).toEqual(earned);

      await pruneSiteEvents();
      await pruneSiteEvents();
      expect(await db.$count(siteEvents)).toBe(0);
      expect((await formRevenue([formId])).get(formId)).toEqual(earned);
      // A signup since does not move the start
      await visit(p.id, ago(1), "form_submit", formId);
      expect((await formRevenue([formId])).get(formId)).toEqual(earned);
      await saveSunset({ months: 9 });
      expect(await isQuiet(visited.id)).toBe(false);
      expect(await isQuiet(silent.id)).toBe(true);
    });

    it("brings everyone back when it is turned off", async () => {
      await reader(200);
      await saveSunset({ months: 6 });
      await saveSunset({ months: null });
      expect(await quietCount()).toBe(0);
    });
  });

  it("the delivery report tells mail services apart and warns", async () => {
    const c = await draft();
    const at = (domain: string, i: number) => ({ campaignId: c.id, email: `p${i}@${domain}`, sentAt: ago(1) });
    const rows: (typeof sends.$inferInsert)[] = [];
    for (let i = 0; i < 100; i++) rows.push({ ...at(i % 2 ? "gmail.com" : "googlemail.com", i), status: i ? "sent" : "complained", firstOpenedAt: i < 10 ? ago(1) : null });
    for (let i = 0; i < 100; i++) rows.push({ ...at("outlook.com", i), status: i < 3 ? "bounced" : "sent", firstOpenedAt: i >= 50 ? ago(1) : null, firstClickedAt: i >= 90 ? ago(1) : null });
    rows.push({ ...at("tea.example", 1), status: "bounced" });
    rows.push({ ...at("gmail.com", 999), status: "sent", sentAt: ago(40) });
    await db.insert(sends).values(rows);
    const r = await deliveryByProvider(30);
    expect(r.map((x) => [x.provider, x.sent, x.bounced, x.complained, x.opened, x.clicked])).toEqual([
      ["gmail", 100, 0, 1, 10, 0],
      ["outlook", 100, 3, 0, 50, 10],
      ["other", 1, 1, 0, 0, 0],
    ]);
    expect(r.map((x) => x.warnings)).toEqual([["complaints", "opens"], ["bounces"], []]);
  });

  it("compares a campaign with the ones before it, once there are three", async () => {
    const made: string[] = [];
    for (let i = 0; i < 4; i++) {
      const c = await draft();
      await db.update(campaigns).set({ status: "sent", startedAt: ago(10 - i) }).where(eq(campaigns.id, c.id));
      for (let k = 0; k < 4; k++) await past(await makeContact(), c.id, 10 - i, { firstOpenedAt: k <= i ? ago(1) : null });
      made.push(c.id);
    }
    expect(await usual(made[2])).toBeNull();
    const u = await usual(made[3]);
    // 1, 2 and 3 of 4 opened.
    expect(u?.campaigns).toBe(3);
    expect(u?.opened).toBeCloseTo(0.5);
    expect((await campaignStats(made[3])).opened).toBe(4);
  });
});
