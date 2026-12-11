// When people get a campaign, how often, how fast a new address may send, sending again, tests of the whole email, splits by chance.
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, contacts, links, media, sends, visitors } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact, makeContacts } from "./helpers/factory";
import { startFakeSmtp } from "./helpers/smtp";
import { saveProvider } from "@/lib/providers";
import { setQuietZone } from "@/lib/channels/settings";
import { createCampaign, duplicateCampaign, getCampaign, resendDraft, sendTest, updateCampaign } from "@/lib/campaigns/service";
import { runCampaign, startCampaign } from "@/lib/campaigns/send";
import { countCampaignRecipients } from "@/lib/campaigns/audience";
import { campaignWords } from "@/lib/campaigns/approval";
import { countLimited, saveSendingRules, sendingRules, warmupCap, warmupToday } from "@/lib/campaigns/timing";
import { createFlow, setFlowStatus, updateFlow } from "@/lib/flows/service";
import { advanceFlows } from "@/lib/flows/engine";
import { enterFlows } from "@/lib/flows/enter";
import { allSteps, byChance } from "@/lib/flows/types";
import { parseBlocks } from "@/lib/email/blocks";
import { addSite } from "@/lib/site/sites";
import { recordEvent } from "@/lib/site/events";
import { createForm, setFormStatus, updateForm } from "@/lib/site/forms";
import { subscribe } from "@/lib/site/subscribe";
import { deleteMedia } from "@/lib/media/service";
import { stopBoss } from "@/lib/queue";

const HOUR = 3600_000;
const run = (id: string, now?: Date) => runCampaign(id, { sleep: async () => {}, ...(now ? { now: () => now } : {}) });
const text = (t: string) => parseBlocks([{ id: "t", type: "text", text: t }]);

describe("better sending", () => {
  let smtp: Awaited<ReturnType<typeof startFakeSmtp>>;
  beforeEach(async () => {
    await resetDb();
    smtp = await startFakeSmtp();
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
  });
  afterEach(() => smtp.stop());
  afterAll(stopBoss);

  const draft = async (patch: object = {}) => updateCampaign((await createCampaign("News")).id, { subject: "News", ...patch });
  const sent = async (patch: object = {}) => {
    const c = await draft(patch);
    expect((await startCampaign(c.id)).ok).toBe(true);
    await run(c.id);
    return c.id;
  };
  const rowsOf = (id: string) => db.select().from(sends).where(eq(sends.campaignId, id));
  const zoneOf = (email: string, timeZone: string | null) => db.update(contacts).set({ timeZone }).where(eq(contacts.email, email));
  const hourIn = (d: Date, timeZone: string) => Number(new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(d));

  describe("each person's own time", () => {
    it("at an hour where people live, within a day of the start; a place the database does not know counts as the owner's", async () => {
      await setQuietZone("Europe/Dublin");
      const zones: Record<string, string | null> = { "a@example.com": "America/New_York", "b@example.com": "Asia/Tokyo", "c@example.com": null, "d@example.com": "Mars/Base" };
      for (const [email, z] of Object.entries(zones)) {
        await makeContact({ email });
        await zoneOf(email, z);
      }
      const start = new Date(Date.now() + 48 * HOUR);
      const c = await draft({ sendTime: "zone", sendHour: 9 });
      // As an approved request does: the list is fixed now, the sending starts later.
      expect(await startCampaign(c.id, { at: start, fixRecipientsNow: true })).toEqual({ ok: true, recipients: 4 });
      const rows = await rowsOf(c.id);
      for (const r of rows) {
        const own = zones[r.email] && zones[r.email] !== "Mars/Base" ? zones[r.email]! : "Europe/Dublin";
        expect([r.email, hourIn(r.nextAttemptAt!, own)]).toEqual([r.email, 9]);
        expect(r.nextAttemptAt!.getTime()).toBeGreaterThanOrEqual(start.getTime());
        expect(r.nextAttemptAt!.getTime()).toBeLessThan(start.getTime() + 24 * HOUR + 1);
      }
    });

    it("follows time settings changed after approval, counted from the scheduled moment", async () => {
      await setQuietZone("UTC");
      await makeContacts(2);
      const at = new Date(new Date().setUTCMinutes(0, 0, 0) - 2 * HOUR);
      const hour = (n: number) => new Date(at.getTime() + n * HOUR).getUTCHours();
      const times = async (before: object, after: object) => {
        const c = await draft(before);
        await startCampaign(c.id, { at: new Date(Date.now() + 24 * HOUR), fixRecipientsNow: true });
        if (Object.keys(after).length) await updateCampaign(c.id, after);
        // The moment came two hours ago and the worker is late.
        await db.update(campaigns).set({ scheduledAt: at }).where(eq(campaigns.id, c.id));
        await runCampaign(c.id, { sleep: async () => {}, maxBatches: 0 });
        return (await rowsOf(c.id)).map((r) => r.nextAttemptAt && (r.nextAttemptAt.getTime() - at.getTime()) / HOUR);
      };
      expect(await times({}, { sendTime: "zone", sendHour: hour(5) })).toEqual([5, 5]);
      expect(await times({ sendTime: "zone", sendHour: hour(5) }, { sendHour: hour(7) })).toEqual([7, 7]);
      expect(await times({ sendTime: "zone", sendHour: hour(5) }, { sendTime: "once" })).toEqual([null, null]);
      // Being late does not move anyone to the next day.
      expect(await times({ sendTime: "zone", sendHour: hour(0) }, {})).toEqual([0, 0]);
    });

    it("waits for each person's turn", async () => {
      const [first] = await makeContacts(2);
      const hour = (new Date().getUTCHours() + 5) % 24;
      const id = await sent({ sendTime: "zone", sendHour: hour });
      expect(smtp.messages).toHaveLength(0);
      expect((await getCampaign(id))!.status).toBe("sending");
      await db.update(sends).set({ nextAttemptAt: new Date(Date.now() - 1000) }).where(eq(sends.email, first.email));
      await run(id);
      expect(smtp.messages.map((m) => m.to)).toEqual([first.email]);
    });

    it("at the hour each person usually opens, else the hour most people do", async () => {
      const [early, late] = [await makeContact({ email: "early@example.com" }), await makeContact({ email: "late@example.com" })];
      const fresh = await makeContact({ email: "fresh@example.com" });
      const day = new Date(new Date().setUTCHours(0, 0, 0, 0) - 5 * 24 * HOUR);
      for (let i = 0; i < 4; i++) {
        const [old] = await db.insert(campaigns).values({ name: `Old ${i}`, status: "sent" }).returning();
        const openedAt = (h: number) => new Date(day.getTime() + h * HOUR + i * 60_000);
        await db.insert(sends).values({ campaignId: old.id, contactId: early.id, email: early.email, status: "sent", firstOpenedAt: openedAt(6) });
        if (i < 3) await db.insert(sends).values({ campaignId: old.id, contactId: late.id, email: late.email, status: "sent", firstOpenedAt: openedAt(i === 0 ? 6 : 21) });
      }
      const c = await draft({ sendTime: "habit", sendHour: 12 });
      await startCampaign(c.id, { at: new Date(Date.now() + 24 * HOUR), fixRecipientsNow: true });
      const at = Object.fromEntries((await rowsOf(c.id)).map((r) => [r.email, r.nextAttemptAt!.getUTCHours()]));
      expect(at).toEqual({ "early@example.com": 6, "late@example.com": 21, "fresh@example.com": 12 });
      // With enough opens to go by, the hour most people open stands in for the owner's.
      const [old] = await db.insert(campaigns).values({ name: "Many", status: "sent" }).returning();
      for (const p of await makeContacts(15)) await db.insert(sends).values({ campaignId: old.id, contactId: p.id, email: p.email, status: "sent", firstOpenedAt: new Date(day.getTime() + 18 * HOUR) });
      const next = await draft({ sendTime: "habit", sendHour: 12 });
      await startCampaign(next.id, { at: new Date(Date.now() + 24 * HOUR), fixRecipientsNow: true });
      expect((await rowsOf(next.id)).find((r) => r.contactId === fresh.id)!.nextAttemptAt!.getUTCHours()).toBe(18);
    });

    it("belongs to email campaigns that everyone can get apart", async () => {
      await makeContacts(25);
      const c = await draft({ sendTime: "zone", abTest: { subjectB: "B", previewTextB: "", testPercent: 20, waitHours: 1, metric: "opens" } });
      expect(await startCampaign(c.id)).toMatchObject({ ok: false, error: expect.stringContaining("An A/B test compares people who get the email at the same time") });
      const sms = await createCampaign("Text", "sms");
      await expect(updateCampaign(sms.id, { sendTime: "zone" })).rejects.toThrow("Only an email campaign");
      await expect(updateCampaign(c.id, { sendHour: 24 })).rejects.toThrow("between 0 and 23");
    });

    it("learns where people are from their own browser only", async () => {
      await addSite("https://shop.example.com");
      const c = await makeContact({ email: "a@example.com" });
      const zone = async (email: string) => (await db.select().from(contacts).where(eq(contacts.email, email)))[0].timeZone;
      const own = randomUUID();
      await db.insert(visitors).values({ id: own, contactId: c.id });
      const visit = { kind: "page_view" as const, url: "https://shop.example.com/" };
      await recordEvent({ ...visit, visitorId: own, timeZone: "Europe/Lisbon" });
      expect(await zone("a@example.com")).toBe("Europe/Lisbon");
      await recordEvent({ ...visit, visitorId: own, timeZone: "'; drop table" });
      expect(await zone("a@example.com")).toBe("Europe/Lisbon");
      const f = await createForm({ name: "F", kind: "popup" });
      await updateForm(f.id, { confirm: false });
      await setFormStatus(f.id, "live");
      await subscribe({ formId: f.id, email: "a@example.com", visitorId: randomUUID(), timeZone: "Asia/Tokyo" });
      expect(await zone("a@example.com")).toBe("Europe/Lisbon");
      await subscribe({ formId: f.id, email: "new@example.com", timeZone: "Asia/Tokyo" });
      expect(await zone("new@example.com")).toBe("Asia/Tokyo");
    });
  });

  describe("the message limit", () => {
    it("skips people a campaign or flow reached lately, says why, and lets a campaign opt out", async () => {
      const [a] = await makeContacts(3);
      expect(await saveSendingRules({ limitHours: 0, warmup: false })).toMatchObject({ ok: false });
      await saveSendingRules({ limitHours: 24, warmup: false });
      await sent({ filter: { version: 1, match: "all", conditions: [{ type: "field", field: "email", op: "equals", value: a.email }] } });
      expect(smtp.messages).toHaveLength(1);
      const next = await draft();
      expect(await countLimited(next, 24)).toBe(1);
      const id = await sent();
      expect(smtp.messages).toHaveLength(3);
      expect((await rowsOf(id)).filter((r) => r.status === "skipped")).toMatchObject([{ email: a.email, error: "Had another email within 24 hours." }]);
      expect((await getCampaign(id))!.status).toBe("sent");
      await sent({ ignoreLimit: true });
      expect(smtp.messages).toHaveLength(6);
      // Emails older than the limit do not count.
      await db.update(sends).set({ sentAt: new Date(Date.now() - 25 * HOUR) });
      await sent();
      expect(smtp.messages).toHaveLength(9);
    });

    it("never holds back a flow's email, which counts towards it", async () => {
      const a = await makeContact({ email: "a@example.com" });
      await saveSendingRules({ limitHours: 24, warmup: false });
      await sent();
      const f = await updateFlow((await createFlow({ name: "Hi", trigger: { type: "tag_added", tag: "x" } })).id, { steps: [{ type: "email" }] });
      const step = allSteps(f.steps)[0] as { campaignId: string };
      await updateCampaign(step.campaignId, { subject: "Flow" });
      await setFlowStatus(f.id, "live");
      await enterFlows({ type: "tag_added", tag: "x" }, a.id);
      await advanceFlows();
      await run(step.campaignId);
      expect(smtp.messages.map((m) => m.subject)).toEqual(["News", "Flow"]);
      await db.update(sends).set({ sentAt: new Date(Date.now() - 30 * HOUR) }).where(eq(sends.campaignId, (await db.select().from(campaigns).where(isNull(campaigns.flowId)))[0].id));
      await sent();
      expect(smtp.messages).toHaveLength(2);
    });
  });

  describe("warm-up", () => {
    it("grows every day and ends after four weeks", () => {
      const days = [1, 2, 8, 15, 22, 28].map((d) => warmupCap("2026-02-20", new Date(Date.parse("2026-02-20") + (d - 1) * 24 * HOUR).toISOString().slice(0, 10))!);
      expect(days[0]).toBe(50);
      for (let i = 1; i < days.length; i++) expect(days[i]).toBeGreaterThan(days[i - 1]);
      expect(warmupCap("2026-02-20", "2026-03-20")).toBeNull();
    });

    it("stops a campaign at today's ceiling and goes on the next day", async () => {
      await makeContacts(60);
      await saveSendingRules({ limitHours: null, warmup: true });
      const id = await sent();
      expect(smtp.messages).toHaveLength(50);
      expect((await getCampaign(id))!.status).toBe("sending");
      const w = (await warmupToday())!;
      expect(w).toMatchObject({ cap: 50, left: 0, day: 1 });
      expect(w.nextDay.getTime()).toBeGreaterThan(Date.now());
      await run(id);
      expect(smtp.messages).toHaveLength(50);
      await run(id, new Date(w.nextDay.getTime() + HOUR));
      expect(smtp.messages).toHaveLength(60);
      expect((await getCampaign(id))!.status).toBe("sent");
      // Saving the settings again does not begin a new warm-up.
      const from = (await sendingRules()).warmupFrom;
      await saveSendingRules({ limitHours: 24, warmup: true }, new Date(Date.now() + 48 * HOUR));
      expect((await sendingRules()).warmupFrom).toBe(from);
    });
  });

  it("an A/B test that a warm-up spreads over days tests both versions, and waits for the last of them", async () => {
    await makeContacts(200);
    await saveSendingRules({ limitHours: null, warmup: true });
    const id = await sent({ abTest: { subjectB: "B", previewTextB: "", testPercent: 50, waitHours: 1, metric: "opens" } });
    expect(smtp.messages).toHaveLength(50);
    const b = smtp.messages.filter((m) => m.subject === "B").length;
    expect(b).toBeGreaterThan(8);
    expect(b).toBeLessThan(42);
    // Long after the wait, but half of the test group is still to come.
    await db.update(campaigns).set({ startedAt: new Date(Date.now() - 9 * HOUR) }).where(eq(campaigns.id, id));
    await run(id);
    expect((await getCampaign(id))!.abWinner).toBeNull();
    const tomorrow = new Date((await warmupToday())!.nextDay.getTime() + HOUR);
    await run(id, tomorrow);
    expect(smtp.messages).toHaveLength(100);
    expect(smtp.messages.filter((m) => m.subject === "B")).toHaveLength(50);
    expect((await getCampaign(id))!.abWinner).toBeNull();
  });

  it("people a warm-up leaves over get it at their own hour the next day", async () => {
    await makeContacts(55);
    await saveSendingRules({ limitHours: null, warmup: true });
    const hour = new Date().getUTCHours();
    const id = await sent({ sendTime: "zone", sendHour: hour });
    expect(smtp.messages).toHaveLength(50);
    const left = (await rowsOf(id)).filter((r) => r.status === "queued");
    expect(left).toHaveLength(5);
    for (const r of left) expect(r.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now() + 23 * HOUR);
  });

  it("works out people's own times again when the owner starts an approved schedule early or moves it", async () => {
    await makeContacts(2);
    const hour = (new Date().getUTCHours() + 3) % 24;
    const c = await draft({ sendTime: "zone", sendHour: hour });
    await startCampaign(c.id, { at: new Date(Date.now() + 96 * HOUR), fixRecipientsNow: true });
    await startCampaign(c.id, { at: new Date(Date.now() + 120 * HOUR) });
    expect(await rowsOf(c.id)).toHaveLength(0);
    await startCampaign(c.id, { at: new Date(Date.now() + 96 * HOUR), fixRecipientsNow: true });
    await startCampaign(c.id);
    const rows = await rowsOf(c.id);
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(r.nextAttemptAt!.getTime()).toBeLessThan(Date.now() + 4 * HOUR);
  });

  it("a code shown only in version B is asked for, and its pictures stay in the library", async () => {
    await makeContacts(20);
    const [m] = await db.insert(media).values({ kind: "image", filename: "b.png", mime: "image/png", size: 1, storageKey: "none.png" }).returning();
    const b = [{ id: "t", type: "text", text: "Use {{coupon}}" }, { id: "i", type: "image", src: `https://mail.example.com/m/${m.id}/b.png`, alt: "" }];
    const c = await draft({ abTest: { subjectB: "B", previewTextB: "", testPercent: 50, waitHours: 1, metric: "opens", blocksB: b } });
    expect(await startCampaign(c.id)).toMatchObject({ ok: false, error: expect.stringContaining("has no discount code") });
    expect(await deleteMedia(m.id)).toMatchObject({ ok: false, error: expect.stringContaining("shows this file") });
    expect(await sendTest(c.id, "owner@example.com")).toMatchObject({ ok: true });
    expect(smtp.messages.map((x) => x.subject)).toEqual(["[Test A] News", "[Test B] B"]);
    expect(String(smtp.messages[1].html)).toContain("Use SAMPLE");
  });

  it("the message limit does not hold back a campaign that goes again to people who did not open it", async () => {
    const [a, b] = await makeContacts(2);
    await saveSendingRules({ limitHours: 168, warmup: false });
    const again = await resendDraft(await sent());
    expect(await countLimited(again, 168)).toBe(0);
    await startCampaign(again.id);
    // One of them opens the first email after the list was made.
    await db.update(sends).set({ firstOpenedAt: new Date() }).where(and(eq(sends.campaignId, again.resendOf!), eq(sends.contactId, a.id)));
    smtp.messages.length = 0;
    await run(again.id);
    expect(smtp.messages.map((m) => m.to)).toEqual([b.email]);
    expect((await rowsOf(again.id)).find((r) => r.contactId === a.id)).toMatchObject({ status: "skipped", error: "Opened the earlier email before this one went out." });
  });

  it("sends again only to people who got it and did not open it", async () => {
    const people = await makeContacts(4);
    const id = await sent({ filter: null });
    await db.update(sends).set({ firstOpenedAt: new Date() }).where(and(eq(sends.campaignId, id), eq(sends.contactId, people[0].id)));
    await db.update(sends).set({ status: "bounced" }).where(and(eq(sends.campaignId, id), eq(sends.contactId, people[1].id)));
    await makeContact({ email: "later@example.com" });
    const again = await resendDraft(id);
    expect(again).toMatchObject({ status: "draft", resendOf: id, subject: "News", name: "News (again)" });
    expect(await countCampaignRecipients(again)).toBe(2);
    // Someone opens the first one before the second goes out.
    await db.update(sends).set({ firstOpenedAt: new Date() }).where(and(eq(sends.campaignId, id), eq(sends.contactId, people[2].id)));
    smtp.messages.length = 0;
    expect(await startCampaign(again.id)).toEqual({ ok: true, recipients: 1 });
    await run(again.id);
    expect(smtp.messages.map((m) => m.to)).toEqual([people[3].email]);
    // A copy keeps the same people, and a campaign that is gone leaves nobody, not everybody.
    const copy = await duplicateCampaign(again.id);
    expect(copy.resendOf).toBe(id);
    await db.delete(campaigns).where(eq(campaigns.id, id));
    expect(await countCampaignRecipients(copy)).toBe(0);
    await expect(resendDraft(copy.id)).rejects.toThrow("Only an email campaign that has been sent");
  });

  it("an A/B test can be of the whole email", async () => {
    await makeContacts(20);
    const b = [{ id: "t", type: "text", text: "Words of B" }, { id: "l", type: "button", label: "Go", href: "https://shop.example.com/only-b" }];
    const c = await draft({ blocks: text("Words of A"), abTest: { subjectB: "B", previewTextB: "", testPercent: 50, waitHours: 1, metric: "clicks", blocksB: b } });
    expect((await campaignWords(c)).html).toContain("Words of B");
    await startCampaign(c.id);
    await run(c.id);
    expect(smtp.messages).toHaveLength(10);
    for (const m of smtp.messages) expect(String(m.html)).toContain(m.subject === "B" ? "Words of B" : "Words of A");
    expect((await db.select().from(links)).map((l) => l.url)).toEqual(["https://shop.example.com/only-b"]);
    await db.update(sends).set({ firstClickedAt: new Date() }).where(eq(sends.variant, "b"));
    await db.update(sends).set({ sentAt: new Date(Date.now() - 2 * HOUR) }).where(eq(sends.status, "sent"));
    await db.update(campaigns).set({ startedAt: new Date(Date.now() - 2 * HOUR) }).where(eq(campaigns.id, c.id));
    await run(c.id);
    expect(smtp.messages).toHaveLength(20);
    for (const m of smtp.messages.slice(10)) expect(String(m.html)).toContain("Words of B");
    // Sent again, it is the winner that goes.
    expect(await resendDraft(c.id)).toMatchObject({ subject: "B", blocks: [{ text: "Words of B" }, {}], abTest: null });
    await expect(updateCampaign((await draft()).id, { abTest: { subjectB: "B", previewTextB: "", testPercent: 50, waitHours: 1, metric: "clicks", blocksB: [{ type: "nonsense" }] } })).rejects.toThrow();
  });

  it("a split by chance sends about its share each way, and the same person the same way", async () => {
    const ids = Array.from({ length: 4000 }, () => randomUUID());
    const yes = ids.filter((id) => byChance(id, "s1", 30)).length;
    expect(yes / 4000).toBeGreaterThan(0.26);
    expect(yes / 4000).toBeLessThan(0.34);
    // Two splits in one flow are independent of each other.
    const both = ids.filter((id) => byChance(id, "s1", 50) && byChance(id, "s2", 50)).length;
    expect(both / 4000).toBeGreaterThan(0.21);
    expect(both / 4000).toBeLessThan(0.29);

    const people = await makeContacts(40);
    const f = await updateFlow((await createFlow({ name: "Two ways", trigger: { type: "tag_added", tag: "x" } })).id, {
      steps: [{ type: "split", percent: 50, filter: { version: 1, match: "all", conditions: [] }, yes: [{ type: "email" }], no: [{ type: "email" }] }],
    });
    const split = f.steps[0] as Extract<(typeof f.steps)[number], { type: "split" }>;
    expect(split.percent).toBe(50);
    const [y, n] = [split.yes[0], split.no[0]] as { campaignId: string }[];
    for (const c of [y, n]) await updateCampaign(c.campaignId, { subject: "Hi" });
    await setFlowStatus(f.id, "live");
    for (const p of people) await enterFlows({ type: "tag_added", tag: "x" }, p.id);
    await advanceFlows();
    const queued = await db.select().from(sends).where(inArray(sends.campaignId, [y.campaignId, n.campaignId]));
    expect(queued).toHaveLength(40);
    for (const s of queued) expect(s.campaignId === y.campaignId).toBe(byChance(s.contactId!, split.id, 50));
  });
});
