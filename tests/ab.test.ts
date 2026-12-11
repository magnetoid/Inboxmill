import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, sends } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContacts } from "./helpers/factory";
import { startFakeSmtp } from "./helpers/smtp";
import { saveProvider } from "@/lib/providers";
import { createCampaign, getCampaign, updateCampaign } from "@/lib/campaigns/service";
import { recoverStuckSends, runCampaign, startCampaign } from "@/lib/campaigns/send";
import { abResults } from "@/lib/campaigns/ab";
import { stopBoss } from "@/lib/queue";

const test = { subjectB: "B: {{first_name}}, new teas", previewTextB: "", testPercent: 20, waitHours: 4, metric: "opens" as "opens" | "clicks" };
const run = (id: string) => runCampaign(id, { sleep: async () => {} });
/** As if the test group was sent `hours` ago. */
const age = async (id: string, hours: number) => {
  const then = new Date(Date.now() - hours * 3600_000);
  await db.update(campaigns).set({ startedAt: then }).where(eq(campaigns.id, id));
  await db.update(sends).set({ sentAt: then }).where(and(eq(sends.campaignId, id), eq(sends.status, "sent")));
};

describe("A/B tests of the subject", () => {
  let smtp: Awaited<ReturnType<typeof startFakeSmtp>>;
  beforeEach(async () => {
    await resetDb();
    smtp = await startFakeSmtp();
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "test-only", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
  });
  afterEach(() => smtp.stop());
  afterAll(() => stopBoss());

  async function campaign(people: number, ab = test) {
    await makeContacts(people);
    return updateCampaign((await createCampaign("Teas")).id, { subject: "A: new teas", abTest: ab });
  }

  it("sends A and B to an even test group first, and holds the rest", async () => {
    const c = await campaign(40);
    expect(await startCampaign(c.id)).toEqual({ ok: true, recipients: 40 });
    await run(c.id);
    const subjects = smtp.messages.map((m) => m.subject).sort();
    expect(subjects).toHaveLength(8);
    expect(subjects.filter((s) => s === "A: new teas")).toHaveLength(4);
    expect(subjects.filter((s) => s.startsWith("B: Person"))).toHaveLength(4);
    const after = await getCampaign(c.id);
    expect(after).toMatchObject({ status: "sending", abWinner: null });
    const [held] = await db.select({ n: sql<number>`count(*)::int` }).from(sends).where(and(eq(sends.campaignId, c.id), eq(sends.status, "queued")));
    expect(held.n).toBe(32);
    // Running again before the wait is over sends nothing more.
    await run(c.id);
    expect(smtp.messages).toHaveLength(8);
  });

  it("after the wait, picks the version more people opened and sends it to the rest", async () => {
    const c = await campaign(40);
    await startCampaign(c.id);
    await run(c.id);
    await db.update(sends).set({ firstOpenedAt: new Date() }).where(and(eq(sends.campaignId, c.id), eq(sends.variant, "b")));
    await age(c.id, 5);
    await run(c.id);
    const done = (await getCampaign(c.id))!;
    expect(done).toMatchObject({ status: "sent", abWinner: "b" });
    expect(done.abDecidedAt).toBeInstanceOf(Date);
    expect(smtp.messages).toHaveLength(40);
    expect(smtp.messages.slice(8).every((m) => m.subject.startsWith("B: Person"))).toBe(true);
    const r = await abResults(c.id);
    expect(r).toMatchObject({ winner: "b", metric: "opens", a: { sent: 4, opened: 0 }, b: { sent: 4, opened: 4 }, rest: { sent: 32 } });
  });

  it("a tie goes to A, and clicks can decide instead of opens", async () => {
    const c = await campaign(20, { ...test, metric: "clicks", testPercent: 50 });
    await startCampaign(c.id);
    await run(c.id);
    expect(smtp.messages).toHaveLength(10);
    // More opens for B, but the test counts clicks: none either side.
    await db.update(sends).set({ firstOpenedAt: new Date() }).where(and(eq(sends.campaignId, c.id), eq(sends.variant, "b")));
    await age(c.id, 5);
    await run(c.id);
    expect((await getCampaign(c.id))!.abWinner).toBe("a");
    expect(smtp.messages.slice(10).every((m) => m.subject === "A: new teas")).toBe(true);
  });

  it("recovery before the first batch sends the test group now, not at decision time", async () => {
    const c = await campaign(40);
    await startCampaign(c.id);
    await recoverStuckSends();
    const soon = await db.execute<{ n: string }>(
      sql`select count(*) as n from pgboss.job where name = 'campaign.send' and singleton_key = ${c.id} and state = 'created' and start_after <= now() + interval '5 seconds'`,
    );
    expect(Number(soon.rows[0].n)).toBe(1);
  });

  it("needs enough people and a second subject", async () => {
    const few = await campaign(19);
    expect(await startCampaign(few.id)).toEqual({ ok: false, error: "An A/B test needs at least 20 people. Turn the test off, or choose more people." });
    const blank = await updateCampaign((await createCampaign("B")).id, { subject: "A", abTest: { ...test, subjectB: " " } });
    expect(await startCampaign(blank.id)).toEqual({ ok: false, error: "Write the second subject line for the A/B test." });
    await expect(updateCampaign(blank.id, { abTest: { ...test, testPercent: 80 } })).rejects.toThrow("The A/B test settings are not valid");
    expect(await db.select().from(sends).where(isNotNull(sends.variant))).toHaveLength(0);
  });
});
