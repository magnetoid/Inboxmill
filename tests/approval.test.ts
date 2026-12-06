import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, sends } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact, makeContacts } from "./helpers/factory";
import { startFakeSmtp } from "./helpers/smtp";
import { saveProvider } from "@/lib/providers";
import { setStatus } from "@/lib/contacts/service";
import { createCampaign, deleteCampaign, getCampaign, updateCampaign } from "@/lib/campaigns/service";
import { runCampaign } from "@/lib/campaigns/send";
import { approveRequest, declineRequest, personalValues, requestSend, WAITING, withdrawRequest } from "@/lib/campaigns/approval";
import { createKey, revokeKey } from "@/lib/mcp/keys";
import { stopBoss } from "@/lib/queue";

type Smtp = Awaited<ReturnType<typeof startFakeSmtp>>;
const run = (id: string) => runCampaign(id, { sleep: async () => {} });

describe("send requests", () => {
  let smtp: Smtp;
  let keyId: string;
  beforeEach(async () => {
    await resetDb();
    keyId = (await createKey({ name: "Janus", access: "prepare" })).key.id;
  });
  afterEach(() => smtp?.stop());
  afterAll(stopBoss);

  async function provider() {
    smtp = await startFakeSmtp();
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
  }
  async function draft(subject = "Hello") {
    const c = await createCampaign("Test");
    return updateCampaign(c.id, { subject, blocks: [{ id: "t", type: "text", text: "Hi {{first_name|there}}" }] });
  }
  const rows = (id: string) => db.select().from(sends).where(eq(sends.campaignId, id));

  it("a request waits and sends nothing", async () => {
    await provider();
    await makeContacts(2);
    const c = await draft();
    expect(await requestSend(c.id, { keyId, note: "Winter letter, as discussed" })).toEqual({ ok: true, recipients: 2 });
    const after = await getCampaign(c.id);
    expect(after).toMatchObject({ status: "awaiting_approval", requestNote: "Winter letter, as discussed", requestedByKeyId: keyId, requestedRecipients: 2 });
    expect(await rows(c.id)).toHaveLength(0);
    await run(c.id);
    expect(smtp.messages).toHaveLength(0);
  });

  it("refuses what the owner's own Send would refuse, and the campaign stays a draft", async () => {
    await makeContact();
    const c = await draft();
    expect(await requestSend(c.id, { keyId })).toMatchObject({ ok: false }); // no provider
    await provider();
    const empty = await draft("");
    expect(await requestSend(empty.id, { keyId })).toEqual({ ok: false, error: "Add a subject line." });
    expect(await requestSend(c.id, { keyId, at: new Date(Date.now() - 60_000) })).toEqual({ ok: false, error: "Choose a time in the future." });
    expect(await requestSend("00000000-0000-4000-8000-000000000000", { keyId })).toMatchObject({ ok: false });
    for (const id of [c.id, empty.id]) expect((await getCampaign(id))?.status).toBe("draft");
    await db.delete((await import("@/db/schema")).contacts);
    expect(await requestSend(c.id, { keyId })).toMatchObject({ ok: false, error: expect.stringContaining("Nobody matches") });
  });

  it("a waiting campaign cannot be changed, deleted or requested again", async () => {
    await provider();
    await makeContact();
    const c = await draft();
    await requestSend(c.id, { keyId });
    await expect(updateCampaign(c.id, { subject: "Changed" })).rejects.toThrow(WAITING);
    await expect(deleteCampaign(c.id)).rejects.toThrow(WAITING);
    expect(await requestSend(c.id, { keyId })).toMatchObject({ ok: false });
    expect((await getCampaign(c.id))?.subject).toBe("Hello");
  });

  it("withdraw and decline turn it back into a draft", async () => {
    await provider();
    await makeContact();
    const c = await draft();
    await requestSend(c.id, { keyId });
    expect(await withdrawRequest(c.id)).toEqual({ ok: true });
    expect((await updateCampaign(c.id, { subject: "Changed" })).subject).toBe("Changed");
    await requestSend(c.id, { keyId });
    expect(await declineRequest(c.id, "Wrong list")).toEqual({ ok: true });
    expect(await getCampaign(c.id)).toMatchObject({ status: "draft", declineReason: "Wrong list", requestedAt: null });
    expect(await withdrawRequest(c.id)).toMatchObject({ ok: false });
    expect(await approveRequest(c.id)).toMatchObject({ ok: false });
    expect(smtp.messages).toHaveLength(0);
  });

  it("approval sends it", async () => {
    await provider();
    await makeContacts(2);
    const c = await draft();
    await requestSend(c.id, { keyId });
    expect(await approveRequest(c.id)).toEqual({ ok: true, recipients: 2, scheduled: false });
    await run(c.id);
    expect(smtp.messages).toHaveLength(2);
    expect((await getCampaign(c.id))?.status).toBe("sent");
  });

  it("an approved schedule reaches exactly the people the owner approved", async () => {
    await provider();
    const [a, b] = await makeContacts(2);
    const c = await draft();
    await requestSend(c.id, { keyId, at: new Date(Date.now() + 3600_000) });
    expect(await approveRequest(c.id)).toEqual({ ok: true, recipients: 2, scheduled: true });
    const approved = await getCampaign(c.id);
    expect(approved?.status).toBe("scheduled");
    expect(approved?.recipientsFixedAt).toBeInstanceOf(Date);
    expect(await rows(c.id)).toHaveLength(2);

    const late = await makeContact({ email: "late@example.com" });
    await setStatus(b.id, "unsubscribed");
    await db.update(campaigns).set({ scheduledAt: new Date(Date.now() - 60_000) }).where(eq(campaigns.id, c.id));
    await run(c.id);
    expect(smtp.messages.map((m) => m.to)).toEqual([a.email]);
    const all = await rows(c.id);
    expect(all.find((r) => r.email === late.email)).toBeUndefined();
    expect(all.find((r) => r.email === b.email)?.status).toBe("skipped");
    expect((await getCampaign(c.id))?.status).toBe("sent");
  });

  it("cancelling an approved schedule drops its fixed recipient list", async () => {
    await provider();
    await makeContacts(2);
    const c = await draft();
    await requestSend(c.id, { keyId, at: new Date(Date.now() + 3600_000) });
    await approveRequest(c.id);
    const { cancelCampaign } = await import("@/lib/campaigns/send");
    await cancelCampaign(c.id);
    expect(await getCampaign(c.id)).toMatchObject({ status: "draft", recipientsFixedAt: null });
    expect(await rows(c.id)).toHaveLength(0);
  });

  it("when the requested time has passed, the owner chooses to send now", async () => {
    await provider();
    await makeContact();
    const c = await draft();
    await requestSend(c.id, { keyId, at: new Date(Date.now() + 3600_000) });
    await db.update(campaigns).set({ requestedSendAt: new Date(Date.now() - 60_000) }).where(eq(campaigns.id, c.id));
    expect(await approveRequest(c.id)).toEqual({ ok: false, error: "The requested time has passed. Send now or decline." });
    expect((await getCampaign(c.id))?.status).toBe("awaiting_approval");
    expect(await approveRequest(c.id, { sendNow: true })).toMatchObject({ ok: true, scheduled: false });
  });

  it("revoking the key that asked returns the campaign to draft", async () => {
    await provider();
    await makeContact();
    const c = await draft();
    await requestSend(c.id, { keyId });
    await revokeKey(keyId);
    expect((await getCampaign(c.id))?.status).toBe("draft");
  });
  it("approval counts only for the request the owner looked at", async () => {
    await provider();
    await makeContacts(2);
    const c = await draft("Version A");
    await requestSend(c.id, { keyId });
    const seen = { requestedAt: (await getCampaign(c.id))!.requestedAt!.toISOString(), recipients: 2 };
    // While the owner reads the page, the agent swaps the content and asks again.
    await withdrawRequest(c.id);
    await updateCampaign(c.id, { subject: "Version B" });
    await new Promise((r) => setTimeout(r, 5));
    await requestSend(c.id, { keyId });
    expect(await approveRequest(c.id, { seen })).toEqual({ ok: false, error: "This request changed since you opened it. Look at it again before you approve." });
    expect((await getCampaign(c.id))?.status).toBe("awaiting_approval");
    expect(await rows(c.id)).toHaveLength(0);
  });

  it("approval is refused when the people changed since the owner looked", async () => {
    await provider();
    await makeContacts(2);
    const c = await draft();
    await requestSend(c.id, { keyId });
    const seen = { requestedAt: (await getCampaign(c.id))!.requestedAt!.toISOString(), recipients: 2 };
    await makeContact();
    for (const opts of [{ seen }, { seen, sendNow: true }]) {
      expect(await approveRequest(c.id, opts)).toEqual({ ok: false, error: "The people who would get this changed since you opened it. Look at it again before you approve." });
      expect((await getCampaign(c.id))?.status).toBe("awaiting_approval");
      expect(await rows(c.id)).toHaveLength(0);
    }
    expect(await approveRequest(c.id, { seen: { ...seen, recipients: 3 } })).toMatchObject({ ok: true, recipients: 3 });
  });

  it("an agent's edit is refused once a campaign is scheduled, approved or set by the owner", async () => {
    await provider();
    await makeContacts(2);
    const c = await draft();
    await requestSend(c.id, { keyId, at: new Date(Date.now() + 3600_000) });
    await approveRequest(c.id);
    await expect(updateCampaign(c.id, { subject: "Swapped" }, { allowed: ["draft"] })).rejects.toThrow("Only a draft can be changed.");
    expect((await getCampaign(c.id))?.subject).toBe("Hello");
    // The owner may still correct a scheduled campaign in the editor.
    expect((await updateCampaign(c.id, { subject: "Owner's fix" })).subject).toBe("Owner's fix");
  });
  it("shows the owner what the personal fields really hold for the people on the list", async () => {
    await makeContact({ email: "a@example.com", firstName: "Ana", fields: { note: "Thanks!" } });
    await makeContact({ email: "b@example.com", firstName: "Ana", fields: { note: "Buy now at shady.example/" + "x".repeat(60) } });
    await makeContact({ email: "c@example.com", firstName: "Bo", fields: {} });
    const out = await makeContact({ email: "d@example.com", firstName: "Hidden", fields: { note: "not a recipient" } });
    await setStatus(out.id, "unsubscribed");
    const v = await personalValues(null, ["first_name", "fields.note", "fields.missing"]);
    expect(v[0]).toEqual({ field: "first_name", different: 2, empty: 0, common: [{ value: "Ana", people: 2 }, { value: "Bo", people: 1 }], longest: ["Ana", "Bo"] });
    expect(v[1]).toMatchObject({ field: "fields.note", different: 2, empty: 1 });
    expect(v[1].longest[0]).toContain("shady.example");
    expect(v[2]).toEqual({ field: "fields.missing", different: 0, empty: 3, common: [], longest: [] });
  });
});
