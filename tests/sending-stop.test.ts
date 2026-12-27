import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { contacts, imports, sends } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact, makeContacts } from "./helpers/factory";
import { startFakeSmtp } from "./helpers/smtp";
import { startFakeTwilio, TWILIO_SID, TWILIO_TOKEN } from "./helpers/twilio";
import { saveProvider } from "@/lib/providers";
import { saveTextSettings, setQuietZone } from "@/lib/channels/settings";
import { setChannelConsent, setPhone } from "@/lib/channels/consent";
import { createCampaign, getCampaign, updateCampaign } from "@/lib/campaigns/service";
import { runCampaign, startCampaign } from "@/lib/campaigns/send";
import { setStopping } from "@/lib/stopping";
import { startWorker } from "@/worker/run";
import { enqueue, getBoss, JOBS, stopBoss } from "@/lib/queue";
import { createImport, runImport } from "@/lib/contacts/import";
import { deleteContact } from "@/lib/contacts/service";

const statuses = async (id: string) => (await db.select({ status: sends.status }).from(sends).where(eq(sends.campaignId, id))).map((r) => r.status).sort();
const count = (list: string[], status: string) => list.filter((s) => s === status).length;

describe("stopping the worker in the middle of a send", () => {
  let smtp: Awaited<ReturnType<typeof startFakeSmtp>> | undefined;
  let twilio: Awaited<ReturnType<typeof startFakeTwilio>> | undefined;
  beforeEach(async () => {
    await resetDb();
    setStopping(false);
    // Jobs that other tests left behind would keep the worker busy first.
    await getBoss();
    await db.execute(sql`delete from pgboss.job`);
  });
  afterEach(async () => {
    setStopping(false);
    delete process.env.TWILIO_API_BASE;
    await smtp?.stop();
    await twilio?.stop();
    smtp = twilio = undefined;
  });
  afterAll(stopBoss);

  async function emailCampaign(people: number, ratePerSecond: number) {
    smtp = await startFakeSmtp();
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond });
    await makeContacts(people);
    return updateCampaign((await createCampaign("News")).id, { subject: "Hello", blocks: [{ id: "t", type: "text", text: "Hi." }] });
  }

  it("ends after the email in hand; the rest wait in the queue and get it once later", async () => {
    const c = await emailCampaign(8, 1000);
    await startCampaign(c.id);
    let n = 0;
    // The signal arrives while the third email's slot runs out.
    await runCampaign(c.id, { sleep: async () => void (++n === 3 && setStopping()) });
    expect(smtp!.messages).toHaveLength(3);
    const now = await statuses(c.id);
    expect([count(now, "sent"), count(now, "queued")]).toEqual([3, 5]);
    expect((await getCampaign(c.id))?.status).toBe("sending");

    // While stopping, a run that begins does not take anyone.
    await runCampaign(c.id, { sleep: async () => {} });
    expect(smtp!.messages).toHaveLength(3);
    expect(count(await statuses(c.id), "queued")).toBe(5);

    // The next worker goes on where this one stopped.
    setStopping(false);
    await runCampaign(c.id, { sleep: async () => {} });
    expect(smtp!.messages).toHaveLength(8);
    expect(new Set(smtp!.messages.map((x) => x.to)).size).toBe(8);
    expect(count(await statuses(c.id), "sent")).toBe(8);
    expect((await getCampaign(c.id))?.status).toBe("sent");
  });

  it("does the same for texts", async () => {
    twilio = await startFakeTwilio();
    process.env.TWILIO_API_BASE = twilio.url;
    await saveTextSettings({ accountSid: TWILIO_SID, authToken: TWILIO_TOKEN, smsFrom: "+15005550006", whatsappFrom: "+15005550009" });
    await setQuietZone("UTC");
    for (let i = 0; i < 5; i++) {
      const p = await makeContact({ email: `p${i}@example.com` });
      await setPhone(p.id, `+35386111111${i}`);
      await setChannelConsent(p.id, "sms", true);
    }
    const c = await updateCampaign((await createCampaign("Sale", "sms")).id, { text: "20% off today." });
    await startCampaign(c.id);
    const noon = () => new Date("2026-12-09T12:00:00Z");
    let n = 0;
    await runCampaign(c.id, { now: noon, sleep: async () => void (++n === 2 && setStopping()) });
    expect(twilio.state.messages).toHaveLength(2);
    const now = await statuses(c.id);
    expect([count(now, "sent"), count(now, "queued")]).toEqual([2, 3]);

    setStopping(false);
    await runCampaign(c.id, { now: noon, sleep: async () => {} });
    expect(twilio.state.messages).toHaveLength(5);
    expect(new Set(twilio.state.messages.map((x) => x.To)).size).toBe(5);
  });

  const PEOPLE = 1200;
  const bigImport = () => createImport({ fileName: "big.csv", csv: ["email,first_name", "not an address,X", ...Array.from({ length: PEOPLE }, (_, i) => `p${i}@example.com,P${i}`)].join("\n"), mapping: { email: "email", first_name: "firstName" } });
  const imported = async (id: string) => (await db.select().from(imports).where(eq(imports.id, id)))[0];
  const until = async (ok: () => Promise<boolean>) => {
    for (let i = 0; i < 1200 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 50));
  };

  it("an import ends after the row in hand, and the next worker goes on from there", async () => {
    const id = await bigImport();
    const running = runImport(id);
    await until(async () => (await imported(id)).added > 0);
    setStopping();
    await running;
    const half = await imported(id);
    expect(half).toMatchObject({ status: "queued", total: PEOPLE + 1, skipped: 1, skipReasons: { "Not a valid email": 1 } });
    expect(half.added).toBeLessThan(PEOPLE);
    expect(await db.$count(contacts)).toBe(half.added);
    const waiting = await db.execute<{ n: number }>(sql`select count(*)::int as n from pgboss.job where name = 'import.contacts' and state = 'created' and data->>'importId' = ${id}`);
    expect(waiting.rows[0].n).toBe(1);

    // While stopping, a run that begins takes no row.
    await runImport(id);
    expect(await imported(id)).toMatchObject({ status: "queued", added: half.added, skipped: 1 });

    // Someone the owner deleted in between does not come back.
    setStopping(false);
    const [p0] = await db.select().from(contacts).where(eq(contacts.email, "p0@example.com"));
    await deleteContact(p0.id);
    await runImport(id);
    expect(await imported(id)).toMatchObject({ status: "done", added: PEOPLE, updated: 0, skipped: 1, skipReasons: { "Not a valid email": 1 }, csv: "" });
    expect(await db.$count(contacts)).toBe(PEOPLE - 1);
  }, 90_000);

  it("the worker's stop does not wait for an import to end", async () => {
    const stop = await startWorker({ pollSeconds: 0.5 });
    let stopped = false;
    const id = await bigImport();
    try {
      await enqueue(JOBS.importContacts, { importId: id });
      await until(async () => (await imported(id)).status === "running");
      await stop();
      stopped = true;
    } finally {
      if (!stopped) await stop();
    }
    expect((await imported(id)).status).toBe("queued");
    const jobs = await db.execute<{ state: string }>(sql`select state from pgboss.job where name = 'import.contacts' and data->>'importId' = ${id} order by created_on`);
    expect(jobs.rows.map((j) => j.state)).toEqual(["completed", "created"]);
  }, 90_000);

  it("the worker's stop does not wait for the campaign to end", async () => {
    // Two emails a second: left alone, twelve people take about six seconds.
    const c = await emailCampaign(12, 2);
    const stop = await startWorker({ pollSeconds: 0.5 });
    let stopped = false;
    try {
      await startCampaign(c.id);
      for (let i = 0; i < 600 && smtp!.messages.length === 0; i++) await new Promise((r) => setTimeout(r, 50));
      expect(smtp!.messages.length).toBeGreaterThan(0);
      const began = Date.now();
      await stop();
      stopped = true;
      expect(Date.now() - began).toBeLessThan(3000);
    } finally {
      if (!stopped) await stop();
    }
    const got = smtp!.messages.length;
    expect(got).toBeLessThan(12);
    const now = await statuses(c.id);
    expect([count(now, "sent"), count(now, "queued")]).toEqual([got, 12 - got]);

    // Once it has stopped, the flag is off again: nothing is left behind in this process.
    await runCampaign(c.id, { sleep: async () => {} });
    expect(smtp!.messages).toHaveLength(12);
    expect(new Set(smtp!.messages.map((x) => x.to)).size).toBe(12);
  }, 90_000);
});
