// Holding people back, the funnel, the click map and cohorts.
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { campaignHoldouts, campaigns, contacts, events, flowRuns, flows, links, orders, sends, shops } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact, makeContacts } from "./helpers/factory";
import { startFakeSmtp } from "./helpers/smtp";
import { saveProvider } from "@/lib/providers";
import { cancelCampaign, runCampaign, startCampaign } from "@/lib/campaigns/send";
import { createCampaign, duplicateCampaign, updateCampaign } from "@/lib/campaigns/service";
import { campaignHoldout, flowHoldout } from "@/lib/campaigns/holdout";
import { heldOf } from "@/lib/campaigns/holdout-types";
import { clickMap } from "@/lib/campaigns/click-map";
import { clicksBySide, funnel } from "@/lib/campaigns/stats";
import { createFlow, getFlow, listFlows, setFlowStatus, updateFlow } from "@/lib/flows/service";
import { advanceFlows, HELD_BACK } from "@/lib/flows/engine";
import { enterFlows } from "@/lib/flows/enter";
import { cohorts } from "@/lib/reports";
import { attribute } from "@/lib/shop/link";
import { stopBoss } from "@/lib/queue";

const DAY = 86_400_000;
describe("reports and holdouts", () => {
  let smtp: Awaited<ReturnType<typeof startFakeSmtp>>;
  let n = 0;
  beforeEach(async () => {
    await resetDb();
    n = 0;
    smtp = await startFakeSmtp();
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
    await db.insert(shops).values({ url: "https://shop.example.com", consumerKey: "ck", secret: "x", currency: "EUR" });
  });
  afterEach(() => smtp.stop());
  afterAll(stopBoss);

  const draft = async (patch: object = {}) => updateCampaign((await createCampaign("News")).id, { subject: "News", ...patch });
  const order = (contactId: string | null, placedAt: Date, cents = 1000, extra: object = {}) =>
    db.insert(orders).values({ externalId: `o${++n}`, number: String(n), contactId, email: contactId ? `${contactId}@example.com` : null, status: "completed", totalCents: cents, currency: "EUR", placedAt, ...extra });
  /** An order as the shop sends it: which email earned it is worked out, not given. */
  const credited = async (contactId: string, placedAt: Date, extra: object = {}) => {
    const [o] = await order(contactId, placedAt, 1000, extra).returning({ id: orders.id });
    await attribute([o.id]);
  };
  const heldIds = async (id: string) => (await db.select().from(campaignHoldouts).where(eq(campaignHoldouts.campaignId, id))).map((r) => r.contactId);
  const listed = (id: string) => db.select().from(sends).where(eq(sends.campaignId, id));

  describe("a campaign", () => {
    it("always sends to somebody", () => {
      expect([heldOf(0, 50), heldOf(1, 50), heldOf(2, 50), heldOf(19, 10), heldOf(100, 10)]).toEqual([0, 0, 1, 1, 10]);
    });

    it("sends nothing to those held back, and says how many get it", async () => {
      await makeContacts(20);
      const c = await draft({ holdoutPercent: 20 });
      expect(await startCampaign(c.id)).toEqual({ ok: true, recipients: 16 });
      await runCampaign(c.id, { sleep: async () => {} });
      const held = await heldIds(c.id);
      expect(held).toHaveLength(4);
      expect(smtp.messages).toHaveLength(16);
      const got = (await listed(c.id)).map((s) => s.contactId);
      expect(got.filter((x) => held.includes(x!))).toEqual([]);
      expect((await duplicateCampaign(c.id)).holdoutPercent).toBe(20);
    });

    it("picks anew when a schedule is cancelled, and follows a share changed on a fixed list", async () => {
      await makeContacts(20);
      const c = await draft({ holdoutPercent: 10 });
      const at = new Date(Date.now() + DAY);
      expect(await startCampaign(c.id, { at, fixRecipientsNow: true })).toEqual({ ok: true, recipients: 18 });
      expect(await heldIds(c.id)).toHaveLength(2);
      await cancelCampaign(c.id);
      expect(await heldIds(c.id)).toHaveLength(0);
      await startCampaign(c.id, { at, fixRecipientsNow: true });
      await updateCampaign(c.id, { holdoutPercent: 50 });
      // The owner starts the schedule early.
      expect(await startCampaign(c.id)).toEqual({ ok: true, recipients: 10 });
      await runCampaign(c.id, { sleep: async () => {} });
      expect(await heldIds(c.id)).toHaveLength(10);
      expect(smtp.messages).toHaveLength(10);

      const d = await draft({ holdoutPercent: 50 });
      await startCampaign(d.id, { at, fixRecipientsNow: true });
      await updateCampaign(d.id, { holdoutPercent: 0 });
      expect(await startCampaign(d.id)).toEqual({ ok: true, recipients: 20 });
      await runCampaign(d.id, { sleep: async () => {} });
      expect(await heldIds(d.id)).toHaveLength(0);
      expect(smtp.messages).toHaveLength(30);
    });

    it("gives people who come back onto a fixed list their own sending time", async () => {
      await makeContacts(10);
      const c = await draft({ holdoutPercent: 50, sendTime: "zone", sendHour: 10 });
      await startCampaign(c.id, { at: new Date(Date.now() + 1500), fixRecipientsNow: true });
      await updateCampaign(c.id, { holdoutPercent: 0 });
      await new Promise((r) => setTimeout(r, 1600));
      await runCampaign(c.id, { sleep: async () => {}, maxBatches: 1 });
      const rows = await listed(c.id);
      expect(rows).toHaveLength(10);
      expect(rows.every((r) => r.nextAttemptAt !== null)).toBe(true);
    });

    it("keeps the A/B test to the people who get it", async () => {
      await makeContacts(40);
      const ab = { subjectB: "B", previewTextB: "", testPercent: 50, waitHours: 1, metric: "opens" as const };
      const small = await draft({ holdoutPercent: 50, abTest: ab });
      await db.delete(contacts).where(eq(contacts.email, (await db.select().from(contacts).limit(1))[0].email));
      expect(await startCampaign(small.id)).toEqual({ ok: true, recipients: 20 });
      expect((await listed(small.id)).filter((s) => s.variant)).toHaveLength(10);
      await db.delete(contacts).where(sql`id in (select id from contacts limit 1)`);
      await db.delete(contacts).where(sql`id in (select id from contacts limit 1)`);
      await db.delete(contacts).where(sql`id in (select id from contacts limit 1)`);
      const tooSmall = await draft({ holdoutPercent: 50, abTest: ab });
      expect((await startCampaign(tooSmall.id)).ok).toBe(false);
    });

    it("draws the test group again when the share or the test changes on a fixed list", async () => {
      await makeContacts(100);
      const ab = { subjectB: "B", previewTextB: "", testPercent: 50, waitHours: 1, metric: "opens" as const };
      const groups = async (patch: object) => {
        const c = await draft({ abTest: ab });
        await startCampaign(c.id, { at: new Date(Date.now() + DAY), fixRecipientsNow: true });
        expect((await listed(c.id)).filter((s) => s.variant)).toHaveLength(50);
        await updateCampaign(c.id, patch);
        // The moment has come.
        await db.update(campaigns).set({ scheduledAt: new Date(Date.now() - 1000) }).where(eq(campaigns.id, c.id));
        await runCampaign(c.id, { sleep: async () => {}, maxBatches: 0 });
        const rows = await listed(c.id);
        return [(await heldIds(c.id)).length, ...["a", "b", null].map((v) => rows.filter((s) => s.variant === v).length)];
      };
      expect(await groups({ holdoutPercent: 50 })).toEqual([50, 13, 13, 24]);
      expect(await groups({ abTest: { ...ab, testPercent: 20 } })).toEqual([0, 10, 10, 80]);
      expect(await groups({ abTest: null })).toEqual([0, 0, 0, 100]);
    });

    it("refuses a share that is not one, and one on a flow's email", async () => {
      await expect(draft({ holdoutPercent: 60 })).rejects.toThrow("between 0 and 50%");
      await expect(draft({ holdoutPercent: 1.5 })).rejects.toThrow("between 0 and 50%");
    });

    /** 200 people got it, 100 were held back; `got` and `held` of them ordered for 10 euro. */
    async function world(got: number, held: number, startedAt = new Date(Date.now() - 20 * DAY)) {
      const c = await draft();
      const people = await db.insert(contacts).values(Array.from({ length: 300 }, (_, i) => ({ email: `p${i}@example.com` }))).returning({ id: contacts.id });
      await db.update(campaigns).set({ status: "sent", startedAt }).where(eq(campaigns.id, c.id));
      await db.insert(sends).values(people.slice(0, 200).map((p, i) => ({ campaignId: c.id, contactId: p.id, email: `p${i}@example.com`, status: "sent" as const, sentAt: startedAt })));
      await db.insert(campaignHoldouts).values(people.slice(200).map((p) => ({ campaignId: c.id, contactId: p.id })));
      const soon = new Date(startedAt.getTime() + DAY);
      for (const p of [...people.slice(0, got), ...people.slice(200, 200 + held)]) await order(p.id, soon);
      return { c, people, startedAt };
    }

    it("compares what both groups spent in the two weeks after the start", async () => {
      const { c, people, startedAt } = await world(60, 5);
      // None of these count: before the start, after two weeks, refunded, another currency.
      await order(people[250].id, new Date(startedAt.getTime() - 1000), 99_000);
      await order(people[250].id, new Date(startedAt.getTime() + 14 * DAY + 1000), 99_000);
      await order(people[250].id, new Date(startedAt.getTime() + DAY), 99_000, { status: "refunded" });
      await order(people[250].id, new Date(startedAt.getTime() + DAY), 99_000, { currency: "USD" });
      const r = (await campaignHoldout(c.id))!;
      expect(r.got).toEqual({ people: 200, buyers: 60, revenueCents: 60_000, perPersonCents: 300 });
      expect(r.held).toEqual({ people: 100, buyers: 5, revenueCents: 5_000, perPersonCents: 50 });
      expect(r).toMatchObject({ extraCents: 50_000, verdict: "real", openUntil: null });
    });

    it("does not call luck a result", async () => {
      const a = await world(30, 12);
      expect((await campaignHoldout(a.c.id))!.verdict).toBe("chance");
      await db.delete(contacts);
      const b = await world(8, 1, new Date(Date.now() - DAY * 2));
      const r = (await campaignHoldout(b.c.id))!;
      expect(r.verdict).toBe("early");
      expect(r.openUntil).toBeInstanceOf(Date);
      expect(await campaignHoldout((await draft()).id)).toBeNull();
    });
  });

  describe("a flow", () => {
    it("gives the same share of people nothing every time, and compares from the moment they entered", async () => {
      const people = await makeContacts(60);
      const f = await createFlow({ name: "Thanks", trigger: { type: "event", name: "visit" } });
      const steps = (await updateFlow(f.id, { steps: [{ type: "email" }] })).steps;
      await updateCampaign((steps[0] as { campaignId: string }).campaignId, { subject: "Thanks" });
      await updateFlow(f.id, { holdoutPercent: 50 });
      expect((await setFlowStatus(f.id, "live")).ok).toBe(true);
      for (const p of people) await enterFlows({ type: "event", name: "visit" }, p.id, "1");
      await advanceFlows();
      const held = (await db.select().from(flowRuns)).filter((r) => r.heldOut);
      expect(held.length).toBeGreaterThan(12);
      expect(held.length).toBeLessThan(48);
      expect(held.every((r) => r.status === "left" && r.reason === HELD_BACK)).toBe(true);
      expect(await db.select().from(sends)).toHaveLength(60 - held.length);
      for (const p of people) await enterFlows({ type: "event", name: "visit" }, p.id, "2");
      await advanceFlows();
      const again = (await db.select().from(flowRuns)).filter((r) => r.heldOut && r.entryKey === "2").map((r) => r.contactId).sort();
      expect(again).toEqual(held.map((r) => r.contactId).sort());
      await order(held[0].contactId, new Date(Date.now() + 1000), 4200);
      const r = (await flowHoldout(f.id))!;
      expect(r.held).toMatchObject({ people: held.length, buyers: 1, revenueCents: 4200 });
      expect(r.got.people).toBe(60 - held.length);

      // Another share starts over; the same share again does not. Nobody already waiting is held back later.
      await setFlowStatus(f.id, "paused");
      const since = (await db.select().from(flows))[0].holdoutSince;
      await updateFlow(f.id, { holdoutPercent: 50 });
      expect((await db.select().from(flows))[0].holdoutSince).toEqual(since);
      await updateFlow(f.id, { holdoutPercent: 20 });
      expect((await flowHoldout(f.id))!.got.people).toBe(0);
      await updateFlow(f.id, { holdoutPercent: 0 });
      expect((await getFlow(f.id))!.holdoutPercent).toBe(0);
      expect(await flowHoldout(f.id)).toBeNull();
    });

    it("counts those held back apart, and never holds back a message people asked for", async () => {
      const people = await makeContacts(40);
      const f = await createFlow({ name: "Thanks", trigger: { type: "event", name: "visit" } });
      await updateFlow(f.id, { steps: [{ type: "wait", amount: 1, unit: "days" }], holdoutPercent: 50 });
      await setFlowStatus(f.id, "live");
      for (const p of people) await enterFlows({ type: "event", name: "visit" }, p.id);
      await advanceFlows();
      const [row] = await listFlows();
      expect(row.held).toBeGreaterThan(5);
      expect(row).toMatchObject({ left: 0, entered: 40 - row.held, waiting: 40 - row.held });
      await setFlowStatus(f.id, "paused");
      expect(await updateFlow(f.id, { trigger: { type: "back_in_stock" } })).toMatchObject({ holdoutPercent: 0 });
      await expect(updateFlow(f.id, { holdoutPercent: 10 })).rejects.toThrow("People asked for this message");
    });

    it("leaves alone who came in before the share was set", async () => {
      const people = await makeContacts(30);
      const f = await createFlow({ name: "Thanks", trigger: { type: "event", name: "visit" } });
      await updateFlow(f.id, { steps: [{ type: "wait", amount: 1, unit: "days" }] });
      await setFlowStatus(f.id, "live");
      for (const p of people) await enterFlows({ type: "event", name: "visit" }, p.id);
      await setFlowStatus(f.id, "paused");
      await updateFlow(f.id, { holdoutPercent: 50 });
      await setFlowStatus(f.id, "live");
      await advanceFlows();
      expect((await db.select().from(flowRuns)).filter((r) => r.heldOut)).toEqual([]);
      await expect(updateFlow(f.id, { holdoutPercent: 10 })).rejects.toThrow("Pause the flow");
    });
  });

  it("follows the emails from sent to ordered", async () => {
    const c = await draft();
    const [a, b, d, e] = await makeContacts(4);
    const t = new Date(Date.now() - DAY);
    const row = (p: { id: string; email: string }, more: object) => ({ campaignId: c.id, contactId: p.id, email: p.email, status: "sent" as const, sentAt: t, ...more });
    const rows = await db.insert(sends).values([row(a, { firstClickedAt: t }), row(b, { firstOpenedAt: t, firstClickedAt: t }), row(d, { firstOpenedAt: t }), row(e, { status: "bounced" as const, firstOpenedAt: t })]).returning();
    await db.insert(events).values(rows.slice(0, 2).map((s) => ({ sendId: s.id, campaignId: c.id, kind: "click" as const, createdAt: t })));
    await credited(a.id, new Date());
    await credited(b.id, new Date(), { status: "refunded" });
    await order(d.id, new Date(), 1000);
    const want = { sent: 4, delivered: 3, opened: 3, clicked: 2, ordered: 1 };
    expect(await funnel({ campaignId: c.id })).toEqual(want);
    expect(await funnel({ days: 30 })).toEqual(want);
    expect((await funnel({ campaignId: (await draft()).id })).sent).toBe(0);
  });

  it("counts an order for the one email that led to it, when a flow wrote the same person twice", async () => {
    const c = await draft();
    const p = await makeContact();
    const ago = (days: number) => new Date(Date.now() - days * DAY);
    const write = async (days: number) => {
      const [s] = await db.insert(sends).values({ campaignId: c.id, contactId: p.id, email: p.email, entryKey: `k${days}`, status: "sent", sentAt: ago(days), firstClickedAt: ago(days) }).returning();
      await db.insert(events).values({ sendId: s.id, campaignId: c.id, kind: "click", createdAt: ago(days) });
    };
    await write(9);
    await write(3);
    await write(2);
    await credited(p.id, ago(1));
    expect(await funnel({ campaignId: c.id })).toMatchObject({ sent: 3, clicked: 3, ordered: 1 });
    // A second order after the same click is still one email that led to an order; one after an earlier click is another.
    await credited(p.id, ago(0.5));
    expect((await funnel({ campaignId: c.id })).ordered).toBe(1);
    await credited(p.id, ago(8));
    expect((await funnel({ campaignId: c.id })).ordered).toBe(2);
  });

  it("puts the clicks on the links, apart for each version", async () => {
    const c = await draft();
    await db.update(campaigns).set({ abTest: { subjectB: "B", previewTextB: "", testPercent: 50, waitHours: 1, metric: "opens" }, abWinner: "b" }).where(eq(campaigns.id, c.id));
    const people = await makeContacts(4);
    const url = "https://shop.example.com/?a=1&amp;b=2";
    const [l] = await db.insert(links).values({ campaignId: c.id, url }).returning();
    const rows = await db.insert(sends).values(people.map((p, i) => ({ campaignId: c.id, contactId: p.id, email: p.email, status: "sent" as const, variant: i === 0 ? "a" : i === 1 ? "b" : null }))).returning();
    for (const s of [rows[0], rows[2], rows[2]]) await db.insert(events).values({ sendId: s.id, campaignId: c.id, kind: "click", linkId: l.id });
    const by = await clicksBySide(c.id);
    expect(by.a).toEqual({ delivered: 1, people: new Map([[url, 1]]) });
    expect(by.b).toEqual({ delivered: 3, people: new Map([[url, 1]]) });
    const html = `<a class="x" href="${url}" style="y"><img src="z"></a> <a href='${url}'>Again</a> <a href="{{unsubscribe_url}}">Out</a> <a href="https://shop.example.com/none">No</a>`;
    const out = clickMap(html, by.b.people, by.b.delivered, new Set([url, "https://shop.example.com/none"]));
    expect(out.match(/33\.3%<\/span><\/a>/g)).toHaveLength(2);
    expect(out).toMatch(/No<span[^>]*>0\.0%<\/span>/);
    expect(out).toContain('<a href="{{unsubscribe_url}}">Out</a>');
    expect(out).toContain(`<a class="x" href="${url}" style="y"><img src="z"><span`);
  });

  it("shows how many new customers of each month came back", async () => {
    const now = new Date("2026-12-11T12:00:00Z");
    const [a, b, c, d] = await makeContacts(4);
    for (const day of ["2026-09-03", "2026-10-30", "2026-12-01"]) await order(a.id, new Date(day));
    for (const day of ["2026-09-10", "2026-09-20"]) await order(b.id, new Date(day));
    await order(c.id, new Date("2026-09-11"));
    await order(c.id, new Date("2026-10-11"), 1000, { status: "refunded" });
    await order(d.id, new Date("2026-12-02"));
    await order(null, new Date("2026-12-02"));
    const old = await makeContact();
    for (const day of ["2025-11-30", "2026-09-01"]) await order(old.id, new Date(day));
    expect(await cohorts(now)).toEqual([
      { month: "2026-09", buyers: 3, again: 2, later: [1, 0, 1] },
      { month: "2026-12", buyers: 1, again: 0, later: [] },
    ]);
  });
});
