import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, sends } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact, makeContacts } from "./helpers/factory";
import { startFakeSmtp } from "./helpers/smtp";
import { saveProvider } from "@/lib/providers";
import { addSuppression } from "@/lib/contacts/suppression";
import { setStatus } from "@/lib/contacts/service";
import { createCampaign, getCampaign, updateCampaign } from "@/lib/campaigns/service";
import { cancelCampaign, pauseCampaign, recoverStuckSends, resendUnconfirmed, resumeCampaign, runCampaign, startCampaign } from "@/lib/campaigns/send";
import { stopBoss } from "@/lib/queue";

type Smtp = Awaited<ReturnType<typeof startFakeSmtp>>;
const sleep = async () => {};
const run = (id: string, maxBatches?: number) => runCampaign(id, { sleep, maxBatches });
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);

describe("send engine", () => {
  let smtp: Smtp;
  beforeEach(resetDb);
  afterEach(() => smtp?.stop());
  afterAll(stopBoss);

  async function setup(opts: Parameters<typeof startFakeSmtp>[0] = {}) {
    smtp = await startFakeSmtp(opts);
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "test-only", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
  }
  async function draft(subject = "Hello {{first_name|there}}") {
    const c = await createCampaign("Test");
    return updateCampaign(c.id, { subject, blocks: [{ id: "t", type: "text", text: "Hi {{first_name|there}}, see [teas](https://shop.example.com/teas)." }] });
  }
  const rows = (id: string, status?: (typeof sends.$inferSelect)["status"]) =>
    db.select().from(sends).where(status ? and(eq(sends.campaignId, id), eq(sends.status, status)) : eq(sends.campaignId, id));

  it("everyone subscribed gets exactly one email", async () => {
    await setup();
    const people = await makeContacts(30);
    await setStatus(people[0].id, "unsubscribed");
    await setStatus(people[1].id, "unsubscribed");
    await addSuppression(people[2].email, "bounced");
    const c = await draft();
    expect(await startCampaign(c.id)).toEqual({ ok: true, recipients: 27 });
    await run(c.id);
    expect(smtp.messages).toHaveLength(27);
    expect(new Set(smtp.messages.map((m) => m.to)).size).toBe(27);
    expect(await rows(c.id, "sent")).toHaveLength(27);
    expect(await rows(c.id)).toHaveLength(27);
    const done = await getCampaign(c.id);
    expect(done?.status).toBe("sent");
    expect(done?.finishedAt).toBeInstanceOf(Date);
    const m = smtp.messages[0];
    expect(m.html).toContain("/t/c/");
    expect(m.html).toContain("/t/o/");
    expect(m.headers["list-unsubscribe"]).toContain("/api/unsubscribe/");
    expect(m.subject).toMatch(/^Hello Person\d+$/);
  });

  it("refuses without provider, subject or recipients; campaign stays draft", async () => {
    const c = await draft();
    await makeContact();
    expect(await startCampaign(c.id)).toEqual({ ok: false, error: "Connect a mail provider in Settings first." });
    await setup();
    const noSubject = await draft("  ");
    expect(await startCampaign(noSubject.id)).toEqual({ ok: false, error: "Add a subject line." });
    await updateCampaign(c.id, { filter: { version: 1, match: "all", conditions: [{ type: "tag", op: "has", tag: "nobody-has-this" }] } });
    expect(await startCampaign(c.id)).toEqual({ ok: false, error: "Nobody matches. Choose who gets this campaign." });
    expect((await getCampaign(c.id))?.status).toBe("draft");
    expect((await getCampaign(noSubject.id))?.status).toBe("draft");
    expect(await db.select().from(sends)).toHaveLength(0);
  });

  it("refuses to start a campaign twice", async () => {
    await setup();
    await makeContacts(3);
    const c = await draft();
    await startCampaign(c.id);
    expect(await startCampaign(c.id)).toEqual({ ok: false, error: "This campaign has already been sent and cannot be changed." });
  });

  it("running the job twice sends nothing twice", async () => {
    await setup();
    await makeContacts(120);
    const c = await draft();
    await startCampaign(c.id);
    await Promise.all([run(c.id), run(c.id)]);
    expect(smtp.messages).toHaveLength(120);
    expect(new Set(smtp.messages.map((m) => m.to)).size).toBe(120);
    await run(c.id);
    expect(smtp.messages).toHaveLength(120);
  });

  it("unsubscribe during a send is respected", async () => {
    await setup();
    await makeContacts(60);
    const c = await draft();
    await startCampaign(c.id);
    await run(c.id, 1);
    expect(smtp.messages).toHaveLength(50);
    const [waiting] = await rows(c.id, "queued");
    await setStatus(waiting.contactId!, "unsubscribed");
    await run(c.id);
    expect(smtp.messages).toHaveLength(59);
    expect(smtp.messages.map((m) => m.to)).not.toContain(waiting.email);
    expect((await rows(c.id, "skipped")).map((r) => r.id)).toEqual([waiting.id]);
    expect((await getCampaign(c.id))?.status).toBe("sent");
  });

  it("temporary failure retries later", async () => {
    await setup({ failNext: 1 });
    await makeContact();
    const c = await draft();
    await startCampaign(c.id);
    await run(c.id);
    const [row] = await rows(c.id);
    expect(row).toMatchObject({ status: "queued", attempts: 1 });
    const inMs = row.nextAttemptAt!.getTime() - Date.now();
    expect(inMs).toBeGreaterThan(50_000);
    expect(inMs).toBeLessThan(70_000);
    expect((await getCampaign(c.id))?.status).toBe("sending");
    // not due yet: nothing happens
    await run(c.id);
    expect(smtp.messages).toHaveLength(0);
    await db.update(sends).set({ nextAttemptAt: minutesAgo(1) }).where(eq(sends.id, row.id));
    await run(c.id);
    expect(smtp.messages).toHaveLength(1);
    expect((await getCampaign(c.id))?.status).toBe("sent");
  });

  it("gives up after 5 temporary failures", async () => {
    await setup({ failNext: 1 });
    await makeContact();
    const c = await draft();
    await startCampaign(c.id);
    await db.update(sends).set({ attempts: 4 }).where(eq(sends.campaignId, c.id));
    await run(c.id);
    const [row] = await rows(c.id);
    expect(row).toMatchObject({ status: "failed", attempts: 5 });
    expect(row.error).toBeTruthy();
    expect((await getCampaign(c.id))?.status).toBe("sent");
  });

  it("a mailbox that does not exist is a bounce and is not retried", async () => {
    await setup({ rejectRecipients: ["gone@example.com"] });
    await makeContact({ email: "gone@example.com" });
    await makeContact();
    const c = await draft();
    await startCampaign(c.id);
    await run(c.id);
    const bounced = await rows(c.id, "bounced");
    expect(bounced).toHaveLength(1);
    expect(bounced[0]).toMatchObject({ email: "gone@example.com", attempts: 0 });
    expect(bounced[0].error).toBeTruthy();
    expect(smtp.messages).toHaveLength(1);
    expect((await getCampaign(c.id))?.status).toBe("sent");
  });

  it("crash recovery: claimed rows requeue, handed rows become unconfirmed, nobody is emailed twice", async () => {
    await setup();
    await makeContacts(10);
    const c = await draft();
    await startCampaign(c.id);
    const all = await rows(c.id);
    const claimed = all.slice(0, 3).map((r) => r.id);
    const handed = all.slice(3, 5).map((r) => r.id);
    await db.update(sends).set({ status: "sending", claimedAt: minutesAgo(10) }).where(inArray(sends.id, claimed));
    await db.update(sends).set({ status: "handing", claimedAt: minutesAgo(10), handedAt: minutesAgo(10) }).where(inArray(sends.id, handed));
    // a fresh claim is left alone
    await db.update(sends).set({ status: "sending", claimedAt: minutesAgo(1) }).where(eq(sends.id, all[5].id));

    expect(await recoverStuckSends()).toEqual({ requeued: 3, unconfirmed: 2 });
    await run(c.id);
    expect(smtp.messages).toHaveLength(7);
    expect((await rows(c.id, "unconfirmed")).map((r) => r.id).sort()).toEqual([...handed].sort());
    const sentTo = smtp.messages.map((m) => m.to);
    for (const r of all.slice(3, 6)) expect(sentTo).not.toContain(r.email);

    expect(await resendUnconfirmed(c.id)).toBe(2);
    await run(c.id);
    expect(smtp.messages).toHaveLength(9);
    expect(new Set(smtp.messages.map((m) => m.to)).size).toBe(9);
  });

  it("pause stops the loop; resume finishes it", async () => {
    await setup();
    await makeContacts(60);
    const c = await draft();
    await startCampaign(c.id);
    await run(c.id, 1);
    await pauseCampaign(c.id);
    expect((await getCampaign(c.id))?.status).toBe("paused");
    await run(c.id);
    expect(smtp.messages).toHaveLength(50);
    await resumeCampaign(c.id);
    await run(c.id);
    expect(smtp.messages).toHaveLength(60);
    expect((await getCampaign(c.id))?.status).toBe("sent");
  });

  it("scheduled campaign freezes recipients when it fires", async () => {
    await setup();
    await makeContacts(2);
    const c = await draft();
    const at = new Date(Date.now() + 3600_000);
    expect(await startCampaign(c.id, { at })).toEqual({ ok: true, recipients: 2 });
    const scheduled = await getCampaign(c.id);
    expect(scheduled?.status).toBe("scheduled");
    expect(scheduled?.scheduledAt?.getTime()).toBe(at.getTime());
    expect(await rows(c.id)).toHaveLength(0);
    // too early: nothing is sent
    await run(c.id);
    expect(smtp.messages).toHaveLength(0);

    const late = await makeContact({ email: "late@example.com" });
    await db.update(campaigns).set({ scheduledAt: minutesAgo(1) }).where(eq(campaigns.id, c.id));
    await run(c.id);
    expect(smtp.messages).toHaveLength(3);
    expect(smtp.messages.map((m) => m.to)).toContain(late.email);
    expect((await getCampaign(c.id))?.status).toBe("sent");
  });

  it("cancel turns a scheduled campaign back into a draft", async () => {
    await setup();
    await makeContact();
    const c = await draft();
    await startCampaign(c.id, { at: new Date(Date.now() + 3600_000) });
    await cancelCampaign(c.id);
    const back = await getCampaign(c.id);
    expect(back).toMatchObject({ status: "draft", scheduledAt: null });
    await run(c.id);
    expect(smtp.messages).toHaveLength(0);
  });

  const dueJobs = async (id: string) =>
    (await db.execute<{ n: string }>(sql`select count(*) as n from pgboss.job where name = 'campaign.send' and singleton_key = ${id} and state = 'created' and start_after <= now() + interval '5 seconds'`)).rows[0].n;

  it("send now after a cancelled schedule queues a job that is due now", async () => {
    await setup();
    await makeContact();
    const c = await draft();
    await startCampaign(c.id, { at: new Date(Date.now() + 24 * 3600_000) });
    await cancelCampaign(c.id);
    expect(await startCampaign(c.id)).toMatchObject({ ok: true });
    expect(Number(await dueJobs(c.id))).toBe(1);
  });

  it("refuses a schedule in the past instead of sending at once", async () => {
    await setup();
    await makeContact();
    const c = await draft();
    expect(await startCampaign(c.id, { at: minutesAgo(60 * 24) })).toEqual({ ok: false, error: "Choose a time in the future." });
    expect((await getCampaign(c.id))?.status).toBe("draft");
    expect(await rows(c.id)).toHaveLength(0);
  });

  it("a rejected login pauses the campaign and fails nobody", async () => {
    smtp = await startFakeSmtp({ rejectLogin: true });
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "shop", password: "wrong-one", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
    await makeContacts(3);
    const c = await draft();
    await startCampaign(c.id);
    await run(c.id);
    const after = await getCampaign(c.id);
    expect(after?.status).toBe("paused");
    expect(after?.pauseReason).toMatch(/login|auth/i);
    expect(await rows(c.id, "queued")).toHaveLength(3);
    expect(await rows(c.id, "failed")).toHaveLength(0);
    expect((await rows(c.id)).every((r) => r.attempts === 0)).toBe(true);
  });

  it("ten failures in a row pause the campaign instead of working through the list", async () => {
    await setup({ failNext: 100 });
    await makeContacts(15);
    const c = await draft();
    await startCampaign(c.id);
    await run(c.id);
    const after = await getCampaign(c.id);
    expect(after?.status).toBe("paused");
    expect(after?.pauseReason).toContain("Try again later");
    const all = await rows(c.id);
    expect(all.filter((r) => r.status === "queued")).toHaveLength(15);
    expect(all.filter((r) => r.attempts === 1)).toHaveLength(10);
    await resumeCampaign(c.id);
    expect((await getCampaign(c.id))?.pauseReason).toBeNull();
  });

  it("a connection lost after the message was transmitted is unconfirmed, not retried", async () => {
    await setup({ dropOnData: 1 });
    await makeContact();
    const c = await draft();
    await startCampaign(c.id);
    await run(c.id);
    const [row] = await rows(c.id);
    expect(row.status).toBe("unconfirmed");
    await run(c.id);
    expect(smtp.messages).toHaveLength(0);
  });

  it("a campaign run reuses one SMTP connection", async () => {
    await setup();
    await makeContacts(5);
    const c = await draft();
    await startCampaign(c.id);
    await run(c.id);
    expect(smtp.messages).toHaveLength(5);
    expect(smtp.counts.connections).toBe(1);
  });
});
