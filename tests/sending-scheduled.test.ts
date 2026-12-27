import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { campaignHoldouts, campaigns, contacts, links, sends, topicOptouts } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact, makeContacts } from "./helpers/factory";
import { startFakeSmtp } from "./helpers/smtp";
import { saveProvider } from "@/lib/providers";
import { addTopic } from "@/lib/contacts/topics";
import { createCampaign, DRAFT_ONLY, getCampaign, updateCampaign } from "@/lib/campaigns/service";
import { cancelCampaign, resendUnconfirmed, runCampaign, startCampaign } from "@/lib/campaigns/send";
import { approveRequest, requestSend } from "@/lib/campaigns/approval";
import { saveSendingRules, warmupToday } from "@/lib/campaigns/timing";
import { createKey } from "@/lib/mcp/keys";
import { JOBS, stopBoss } from "@/lib/queue";

const HOUR = 3600_000;
const only = (value: string) => ({ version: 1 as const, match: "all" as const, conditions: [{ type: "field" as const, field: "email", op: "contains" as const, value }] });
const words = (text: string) => [{ id: "t", type: "text" as const, text }];

describe("a scheduled campaign", () => {
  let smtp: Awaited<ReturnType<typeof startFakeSmtp>>;
  let keyId: string;
  beforeEach(async () => {
    await resetDb();
    smtp = await startFakeSmtp();
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
    keyId = (await createKey({ name: "Janus", access: "prepare" })).key.id;
  });
  afterEach(() => smtp.stop());
  afterAll(stopBoss);

  const run = (id: string) => runCampaign(id, { sleep: async () => {} });
  const list = async (id: string) => (await db.select({ email: sends.email }).from(sends).where(eq(sends.campaignId, id))).map((r) => r.email).sort();
  const got = () => smtp.messages.map((x) => x.to).sort();
  const people = async (...emails: string[]) => {
    for (const email of emails) await makeContact({ email });
  };
  const draft = async () => updateCampaign((await createCampaign("News")).id, { subject: "Hello", blocks: words("Hi.") });
  async function approved() {
    const c = await draft();
    await requestSend(c.id, { keyId, at: new Date(Date.now() + HOUR) });
    expect(await approveRequest(c.id)).toMatchObject({ ok: true, scheduled: true });
    return c;
  }
  const due = (id: string) => db.update(campaigns).set({ scheduledAt: new Date(Date.now() - 1000) }).where(eq(campaigns.id, id));

  describe("whose list was fixed when the owner approved it", () => {
    it("goes to the people the owner chose afterwards, and to nobody who joined later", async () => {
      await people("ana@shop.test", "bo@other.test");
      const c = await approved();
      expect(await list(c.id)).toEqual(["ana@shop.test", "bo@other.test"]);
      await updateCampaign(c.id, { filter: only("@shop.test") });
      expect(await list(c.id)).toEqual(["ana@shop.test"]);
      // The owner's change is a new approval of the people there are now. An agent may add people after it.
      await people("late@shop.test");
      await due(c.id);
      await run(c.id);
      expect(got()).toEqual(["ana@shop.test"]);
    });

    it("follows a topic chosen afterwards", async () => {
      await people("ana@shop.test", "bo@other.test");
      const added = await addTopic({ name: "Tea" });
      if (!added.ok) throw new Error(added.error);
      const topic = added.topic;
      const c = await approved();
      const [bo] = await db.select({ id: contacts.id }).from(contacts).where(eq(contacts.email, "bo@other.test"));
      await db.insert(topicOptouts).values({ contactId: bo.id, topicId: topic.id });
      await updateCampaign(c.id, { topicId: topic.id });
      expect(await list(c.id)).toEqual(["ana@shop.test"]);
    });

    it("draws who is held back anew from the new people", async () => {
      await makeContacts(20);
      await people("a@shop.test", "b@shop.test", "c@shop.test", "d@shop.test");
      const c = await approved();
      await updateCampaign(c.id, { holdoutPercent: 50 });
      await updateCampaign(c.id, { filter: only("@shop.test") });
      expect(await list(c.id)).toHaveLength(2);
      expect(await db.$count(campaignHoldouts, eq(campaignHoldouts.campaignId, c.id))).toBe(2);
    });

    it("keeps the approved list when anything else changes, also when the same filter is saved again", async () => {
      await people("ana@shop.test", "bo@other.test");
      const c = await approved();
      await people("late@shop.test");
      await updateCampaign(c.id, { subject: "Hello again", filter: null, topicId: null });
      expect(await list(c.id)).toEqual(["ana@shop.test", "bo@other.test"]);
    });

    it("cannot be changed by an agent", async () => {
      await people("ana@shop.test", "bo@other.test");
      const c = await approved();
      await expect(updateCampaign(c.id, { filter: only("@") }, { allowed: ["draft"], byAgent: true })).rejects.toThrow(DRAFT_ONLY);
      expect(await list(c.id)).toEqual(["ana@shop.test", "bo@other.test"]);
    });

    it("counts clicks on a link put in afterwards", async () => {
      await people("ana@shop.test");
      const c = await approved();
      await updateCampaign(c.id, { blocks: words("Read [the letter](https://example.com/letter).") });
      await due(c.id);
      await run(c.id);
      expect((await db.select().from(links).where(eq(links.campaignId, c.id))).map((l) => l.url)).toContain("https://example.com/letter");
      expect(smtp.messages).toHaveLength(1);
      expect(smtp.messages[0].html).toContain("/t/c/");
    });
  });

  /**
   * Runs `change` and then the campaign's job at the same moment: both wait for the campaign's row, held here, and get it in that
   * order. The job has read the campaign as scheduled by then, because it asks for the row only after that.
   */
  async function duringStart(id: string, change: () => Promise<unknown>) {
    const waiting = async (n: number) => {
      for (let i = 0; i < 400; i++) {
        const r = await db.execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`);
        if (r.rows[0].n >= n) return;
        await new Promise((ok) => setTimeout(ok, 10));
      }
      throw new Error(`${n} did not come to wait`);
    };
    let both: Promise<unknown>[] = [];
    await db.transaction(async (tx) => {
      await tx.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.id, id)).for("update");
      both = [change()];
      await waiting(1);
      both.push(run(id));
      await waiting(2);
    });
    await Promise.all(both);
  }

  describe("that starts while the owner", () => {
    async function scheduled() {
      await people("ana@shop.test");
      const c = await draft();
      expect(await startCampaign(c.id, { at: new Date(Date.now() + HOUR) })).toMatchObject({ ok: true });
      await due(c.id);
      return c;
    }

    it("cancels it stays a draft, and nobody gets it", async () => {
      const c = await scheduled();
      await duringStart(c.id, () => cancelCampaign(c.id));
      expect(await getCampaign(c.id)).toMatchObject({ status: "draft", scheduledAt: null, startedAt: null });
      expect(await list(c.id)).toEqual([]);
      expect(smtp.messages).toHaveLength(0);
    });

    it("moves it to later waits until then", async () => {
      const c = await scheduled();
      const later = new Date(Date.now() + 5 * HOUR);
      await duringStart(c.id, () => startCampaign(c.id, { at: later }));
      expect(await getCampaign(c.id)).toMatchObject({ status: "scheduled", scheduledAt: later, startedAt: null });
      expect(smtp.messages).toHaveLength(0);
      const jobs = await db.execute<{ start_after: string }>(sql`select start_after from pgboss.job where name = ${JOBS.sendCampaign} and state = 'created' and data->>'campaignId' = ${c.id}`);
      expect(jobs.rows.map((j) => Math.round(new Date(j.start_after).getTime() / 1000))).toEqual([Math.round(later.getTime() / 1000)]);
      // And then it goes out once.
      await due(c.id);
      await run(c.id);
      expect(got()).toEqual(["ana@shop.test"]);
    });

    it("changes its words goes out with the new ones", async () => {
      const c = await scheduled();
      await duringStart(c.id, () => updateCampaign(c.id, { subject: "New words" }));
      expect(smtp.messages.map((x) => x.subject)).toEqual(["New words"]);
    });
  });

  it("someone sent to again waits for the next day once the warm-up's day is full, and the job does too", async () => {
    await makeContacts(1);
    await saveSendingRules({ limitHours: null, warmup: true });
    const c = await updateCampaign((await draft()).id, { sendTime: "zone", sendHour: 9 });
    const { cap, nextDay } = (await warmupToday())!;
    // Today's share is used up by another campaign.
    const other = await createCampaign("Other");
    await db.insert(sends).values(Array.from({ length: cap }, (_, i) => ({ campaignId: other.id, email: `x${i}@example.com`, status: "sent" as const, handedAt: new Date(), sentAt: new Date() })));
    await startCampaign(c.id);
    await db.update(sends).set({ status: "unconfirmed" }).where(eq(sends.campaignId, c.id));
    expect(await resendUnconfirmed(c.id)).toBe(1);
    await run(c.id);
    expect(smtp.messages).toHaveLength(0);
    const [row] = await db.select().from(sends).where(eq(sends.campaignId, c.id));
    expect(row.status).toBe("queued");
    expect(row.nextAttemptAt?.getTime()).toBe(nextDay.getTime());
    const jobs = await db.execute<{ start_after: string }>(sql`select start_after from pgboss.job where name = ${JOBS.sendCampaign} and state = 'created' and data->>'campaignId' = ${c.id}`);
    expect(jobs.rows).toHaveLength(1);
    expect(new Date(jobs.rows[0].start_after).getTime()).toBeGreaterThan(Date.now() + 1000);
  });
});
