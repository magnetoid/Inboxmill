import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { flowRuns, sends, user } from "@/db/schema";
import { sql } from "drizzle-orm";
import { resetDb } from "./helpers/db";
import { makeContact, makeContacts } from "./helpers/factory";
import { startFakeSmtp } from "./helpers/smtp";
import { createOwner, signIn } from "@/lib/auth";
import { callerIp, resetSiteLimits } from "@/lib/site/limit";
import { normalizeEmail } from "@/lib/contacts/service";
import { saveProvider } from "@/lib/providers";
import { createCampaign, getCampaign, updateCampaign } from "@/lib/campaigns/service";
import { pauseCampaign, resendUnconfirmed, resumeCampaign, runCampaign, startCampaign, stopCampaign } from "@/lib/campaigns/send";
import { saveJanusSettings, janusCredentials } from "@/lib/janus/settings";
import { createFlow, setFlowStatus, updateFlow } from "@/lib/flows/service";
import { minuteRound } from "@/worker/run";
import { stopBoss } from "@/lib/queue";

beforeEach(async () => {
  await resetDb();
  resetSiteLimits();
});
afterEach(() => vi.unstubAllEnvs());
afterAll(stopBoss);

describe("the owner account", () => {
  it("two people setting up at the same moment make only one owner", async () => {
    const tries = await Promise.allSettled([1, 2, 3, 4].map((n) => createOwner({ name: `P${n}`, email: `p${n}@example.com`, password: "correct horse battery" })));
    expect(tries.filter((t) => t.status === "fulfilled")).toHaveLength(1);
    for (const t of tries) if (t.status === "rejected") expect(String(t.reason)).toMatch(/already set up/i);
    expect(await db.select().from(user)).toHaveLength(1);
    // The database itself refuses a second owner, whichever way it arrives.
    await expect(db.insert(user).values({ id: "second", name: "Second", email: "second@example.com", role: "owner" })).rejects.toThrow();
  });

  it("guessing the password is slowed down per address, also when a guess is right", async () => {
    vi.stubEnv("CLIENT_IP_HEADER", "cf-connecting-ip");
    await createOwner({ name: "Test Owner", email: "owner@example.com", password: "correct horse battery" });
    const from = (ip: string) => new Headers({ "cf-connecting-ip": ip });
    for (let i = 0; i < 10; i++) await signIn("owner@example.com", "wrong password here", from("203.0.113.1"));
    expect(await signIn("owner@example.com", "correct horse battery", from("203.0.113.1"))).toEqual({ error: "Too many tries. Wait a minute and try again." });
    expect(await signIn("owner@example.com", "correct horse battery", from("203.0.113.2"))).toEqual({ ok: true });
  });
});

describe("the caller's address", () => {
  const req = new Request("http://x.example.com", { headers: { "x-forwarded-for": "10.0.0.1", "cf-connecting-ip": "203.0.113.9" } });
  it("comes from the header the owner names, and only then", () => {
    expect(callerIp(req)).toBe("10.0.0.1");
    vi.stubEnv("CLIENT_IP_HEADER", "CF-Connecting-IP");
    expect(callerIp(req)).toBe("203.0.113.9");
    expect(callerIp(new Request("http://x.example.com", { headers: { "x-forwarded-for": "10.0.0.1" } }))).toBe("10.0.0.1");
  });
});

describe("Janus's key", () => {
  it("is not sent to a new address unless it is typed again", async () => {
    await saveJanusSettings({ url: "http://janus.example.com:8643", apiKey: "first-key" });
    expect(await saveJanusSettings({ url: "http://other.example.com:8643", apiKey: "" })).toMatchObject({ ok: false, error: expect.stringMatching(/key again/) });
    expect((await janusCredentials())?.url).toBe("http://janus.example.com:8643");
    expect(await saveJanusSettings({ url: "http://janus.example.com:8643/", apiKey: "" })).toEqual({ ok: true });
    expect(await saveJanusSettings({ url: "http://me:secret@janus.example.com:8643", apiKey: "x" })).toMatchObject({ ok: false });
  });
});

describe("email addresses", () => {
  it.each(["<a@b.com>", "a@b..com", "a,b@x.com", "a..b@x.com", ".a@x.com", "a@-x.com", "a@x.com>"])("refuses %s", (e) => expect(normalizeEmail(e)).toBeNull());
  it.each(["a@b.co", "first.last+tag@sub.example.com", "o'brien@example.com", "info@müller.de"])("accepts %s", (e) => expect(normalizeEmail(e)).toBe(e));
});

describe("pausing and stopping a campaign", () => {
  let smtp: Awaited<ReturnType<typeof startFakeSmtp>>;
  afterEach(() => smtp?.stop());
  const started = async (people: number) => {
    smtp = await startFakeSmtp({});
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "test-only", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
    await makeContacts(people);
    const c = await createCampaign("Test");
    await updateCampaign(c.id, { subject: "Hi", blocks: [{ id: "t", type: "text", text: "Hello" }] });
    await startCampaign(c.id);
    return c.id;
  };
  const count = async (id: string, status: "queued" | "skipped" | "sent" | "sending") => (await db.select().from(sends).where(and(eq(sends.campaignId, id), eq(sends.status, status)))).length;
  /** Does something after the third email. */
  const after3 = (fn: () => Promise<void>) => {
    let n = 0;
    return async () => {
      if (++n === 3) await fn();
    };
  };

  it("pause holds back the rest of the batch at once, and resume sends exactly those", async () => {
    const id = await started(12);
    await runCampaign(id, { sleep: after3(() => pauseCampaign(id)) });
    expect(smtp.messages).toHaveLength(3);
    expect(await count(id, "queued")).toBe(9);
    await resumeCampaign(id);
    await runCampaign(id, { sleep: async () => {} });
    expect(smtp.messages).toHaveLength(12);
    expect(new Set(smtp.messages.map((m) => m.to)).size).toBe(12);
    expect((await getCampaign(id))?.status).toBe("sent");
  });

  it("a paused campaign can be stopped for good", async () => {
    const id = await started(12);
    await stopCampaign(id);
    expect((await getCampaign(id))?.status).toBe("sending"); // only a paused one
    await runCampaign(id, { sleep: after3(() => pauseCampaign(id)) });
    await stopCampaign(id);
    expect((await getCampaign(id))?.status).toBe("cancelled");
    expect(await count(id, "skipped")).toBe(9);
    await resumeCampaign(id);
    await resendUnconfirmed(id);
    await runCampaign(id, { sleep: async () => {} });
    expect(smtp.messages).toHaveLength(3);
  });

  it("stopping while a batch is in hand leaves nobody in the queue", async () => {
    const id = await started(12);
    await runCampaign(id, {
      sleep: after3(async () => {
        await pauseCampaign(id);
        await stopCampaign(id);
      }),
    });
    expect(smtp.messages).toHaveLength(3);
    expect([await count(id, "queued"), await count(id, "sending"), await count(id, "skipped")]).toEqual([0, 0, 9]);
  });

  it("people who may have had the email are not queued again once it is stopped", async () => {
    const id = await started(2);
    await pauseCampaign(id);
    await db.update(sends).set({ status: "unconfirmed" }).where(eq(sends.campaignId, id));
    await stopCampaign(id);
    expect(await resendUnconfirmed(id)).toBe(0);
  });
});

describe("the nightly work", () => {
  it("still happens when the 03:00 minute was missed, and once a night", async () => {
    const f = await createFlow({ name: "Come back", trigger: { type: "no_order", days: 60 } });
    await updateFlow(f.id, { steps: [{ type: "wait", amount: 1, unit: "days" }] });
    await setFlowStatus(f.id, "live");
    const order = async (email: string) => {
      const c = await makeContact({ email });
      await db.execute(sql`insert into orders (external_id, number, email, contact_id, status, total_cents, currency, placed_at) values (${email}, '1', ${email}, ${c.id}, 'completed', 1000, 'EUR', now() - interval '90 days')`);
    };
    const runs = async () => (await db.select().from(flowRuns)).length;
    const round = (t: string) => minuteRound(new Date(t), { advance: async () => {} });
    await order("a@example.com");
    await round("2026-12-07T02:59:00Z");
    expect(await runs()).toBe(0);
    await round("2026-12-07T03:04:00Z");
    expect(await runs()).toBe(1);
    await order("b@example.com");
    await round("2026-12-07T03:06:00Z");
    expect(await runs()).toBe(1);
    await round("2026-12-08T03:01:00Z");
    expect(await runs()).toBe(2);
  });
});
