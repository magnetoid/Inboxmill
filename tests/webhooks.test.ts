import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { webhookDeliveries } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { startFake, type FakeReply, type FakeRequest } from "./helpers/fake-server";
import { setStatus, upsertContact } from "@/lib/contacts/service";
import { addEndpoint, listDeliveries, redeliver, revealSecret, rotateSecret, sendPing, updateEndpoint } from "@/lib/events/endpoints";
import { deliverRound, MAX_ATTEMPTS, recoverDeliveries } from "@/lib/events/deliver";
import { emit } from "@/lib/events/emit";
import { trackEvent } from "@/lib/events/custom";
import { checkUrl, isPrivateAddress, postJson } from "@/lib/net/safe-post";
import { stopBoss } from "@/lib/queue";
import { createForm, setFormStatus, updateForm } from "@/lib/site/forms";
import { subscribe } from "@/lib/site/subscribe";
import { createCampaign, updateCampaign } from "@/lib/campaigns/service";
import { runCampaign, startCampaign } from "@/lib/campaigns/send";
import { saveProvider } from "@/lib/providers";
import { startFakeSmtp } from "./helpers/smtp";

let receiver: Awaited<ReturnType<typeof startFake>>;
let answer: FakeReply = { status: 200, body: { ok: true } };
const got = () => receiver.requests as FakeRequest[];

beforeEach(async () => {
  await resetDb();
  process.env.WEBHOOK_ALLOW_PRIVATE = "1";
  answer = { status: 200, body: { ok: true } };
  receiver = await startFake(() => answer);
});
afterEach(async () => {
  delete process.env.WEBHOOK_ALLOW_PRIVATE;
  await receiver.stop();
});
afterAll(stopBoss);

const later = (min: number) => () => new Date(Date.now() + min * 60_000);
async function endpoint(events: string[]) {
  const r = await addEndpoint(`${receiver.url}/hook`, events);
  if (!r.ok) throw new Error(r.error);
  return r;
}

describe("webhook addresses", () => {
  it("must be on the public internet", async () => {
    delete process.env.WEBHOOK_ALLOW_PRIVATE;
    expect(await checkUrl("http://example.com/hook")).toMatch(/https/);
    expect(await checkUrl("https://127.0.0.1/hook")).toMatch(/private/);
    expect(await checkUrl("https://localhost/hook")).toMatch(/private/);
    expect(await checkUrl("https://[::1]/hook")).toMatch(/private/);
    expect(await checkUrl("https://user:pw@example.com/")).toMatch(/user name/);
    expect(await checkUrl("nonsense")).toMatch(/full address/);
    for (const a of ["::ffff:7f00:1", "::ffff:a9fe:a9fe", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "::ffff:10.0.0.1", "fd00::1", "fe80::1", "0.0.0.0"]) expect(isPrivateAddress(a), a).toBe(true);
    for (const a of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"]) expect(isPrivateAddress(a), a).toBe(false);
    // Even when the address was accepted earlier, nothing is sent to a private one.
    expect(await postJson("https://169.254.169.254/latest", "{}", {})).toMatchObject({ status: null, error: expect.stringMatching(/private/) });
    expect((await addEndpoint("https://127.0.0.1/x", ["contact.unsubscribed"])).ok).toBe(false);
  });

  it("need at least one known event", async () => {
    expect(await addEndpoint(`${receiver.url}/hook`, [])).toMatchObject({ ok: false });
    expect(await addEndpoint(`${receiver.url}/hook`, ["contact.exploded"])).toMatchObject({ ok: false });
  });
});

describe("delivering events", () => {
  it("sends a signed event to the addresses that want it, and to no other", async () => {
    const wants = await endpoint(["contact.unsubscribed"]);
    await endpoint(["campaign.sent"]);
    const c = await makeContact({ email: "ana@example.com" });
    await setStatus(c.id, "unsubscribed");
    await setStatus(c.id, "unsubscribed"); // no change, no event
    expect(await deliverRound()).toBe(1);
    expect(got()).toHaveLength(1);
    const req = got()[0];
    expect(req.body).toMatchObject({ type: "contact.unsubscribed", data: { contact: { id: c.id, email: "ana@example.com", status: "unsubscribed" } } });
    expect(req.headers["inboxmill-event"]).toBe("contact.unsubscribed");
    const [, t, v1] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(String(req.headers["inboxmill-signature"]))!;
    expect(createHmac("sha256", wants.secret).update(`${t}.${req.raw.toString()}`).digest("hex")).toBe(v1);
    expect((await listDeliveries(wants.endpoint.id))[0]).toMatchObject({ status: "delivered", responseStatus: 200 });
  });

  it("tells about subscriptions, signups and bounces, but not about each row of an import", async () => {
    await endpoint(["contact.subscribed", "contact.bounced", "contact.complained"]);
    await upsertContact({ email: "one@example.com" });
    await upsertContact({ email: "two@example.com", fromImport: true });
    const c = await makeContact({ email: "three@example.com" });
    await setStatus(c.id, "bounced");
    await setStatus(c.id, "complained");
    await deliverRound();
    // Events in one round go out side by side, so their order is not fixed.
    expect(got().map((r) => [r.body.type, r.body.data.contact.email]).sort()).toEqual([
      ["contact.bounced", "three@example.com"],
      ["contact.complained", "three@example.com"],
      ["contact.subscribed", "one@example.com"],
      ["contact.subscribed", "three@example.com"],
    ]);
  });

  it("tells about a form signup", async () => {
    await endpoint(["form.submitted"]);
    const f = await createForm({ name: "Popup", kind: "popup" });
    await updateForm(f.id, { confirm: false, tags: [] });
    expect(await setFormStatus(f.id, "live")).toEqual({ ok: true });
    expect(await subscribe({ formId: f.id, email: "di@example.com" })).toEqual({ ok: true });
    await deliverRound();
    expect(got()[0].body).toMatchObject({ type: "form.submitted", data: { form: { id: f.id, name: "Popup" }, new_contact: true, must_confirm: false, contact: { email: "di@example.com" } } });
  });

  it("tells when a campaign has finished, with its numbers", async () => {
    const smtp = await startFakeSmtp();
    try {
      await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
      await endpoint(["campaign.sent"]);
      await makeContact();
      await makeContact();
      const c = await createCampaign("Winter");
      await updateCampaign(c.id, { subject: "Hi", blocks: [{ id: "t", type: "text", text: "Hello" }] });
      expect(await startCampaign(c.id)).toMatchObject({ ok: true });
      await runCampaign(c.id, { sleep: async () => {} });
      await deliverRound();
      expect(got().map((r) => r.body)).toEqual([expect.objectContaining({ type: "campaign.sent", data: { campaign: expect.objectContaining({ id: c.id, name: "Winter", subject: "Hi", sent: 2, failed: 0 }) } })]);
    } finally {
      await smtp.stop();
    }
  });

  it("passes on events that came in through the API", async () => {
    await endpoint(["event.tracked"]);
    const c = await makeContact({ email: "ana@example.com" });
    await trackEvent({ email: "ana@example.com", name: "Started trial", properties: { plan: "pro" } });
    await deliverRound();
    expect(got()[0].body).toMatchObject({ type: "event.tracked", data: { event: { name: "Started trial", properties: { plan: "pro" }, contact_id: c.id }, contact: { id: c.id } } });
  });

  it("tries again with growing pauses, then gives up, and can be sent again by hand", async () => {
    const ep = await endpoint(["contact.unsubscribed"]);
    answer = { status: 500, body: {} };
    await setStatus((await makeContact()).id, "unsubscribed");
    await deliverRound();
    let [d] = await listDeliveries(ep.endpoint.id);
    expect(d).toMatchObject({ status: "waiting", attempts: 1, responseStatus: 500 });
    expect(d.nextAttemptAt.getTime() - Date.now()).toBeGreaterThan(50_000);
    expect(await deliverRound()).toBe(0); // not yet
    for (let i = 1; i < MAX_ATTEMPTS; i++) await deliverRound({ now: later(60 * 24 * i) });
    [d] = await listDeliveries(ep.endpoint.id);
    expect(d).toMatchObject({ status: "failed", attempts: MAX_ATTEMPTS });
    expect(got()).toHaveLength(MAX_ATTEMPTS);
    answer = { status: 204 };
    expect(await redeliver(d.id)).toEqual({ ok: true });
    await deliverRound();
    expect((await listDeliveries(ep.endpoint.id))[0].status).toBe("delivered");
    expect(await redeliver(d.id)).toMatchObject({ ok: false });
  });

  it("does not follow a redirect", async () => {
    const ep = await endpoint(["contact.unsubscribed"]);
    answer = { status: 302, headers: { location: "http://169.254.169.254/" } };
    await setStatus((await makeContact()).id, "unsubscribed");
    await deliverRound();
    expect((await listDeliveries(ep.endpoint.id))[0]).toMatchObject({ status: "waiting", error: expect.stringMatching(/redirect/) });
    expect(got()).toHaveLength(1);
  });

  it("holds events while an address is paused, but a test reaches it", async () => {
    const ep = await endpoint(["contact.unsubscribed"]);
    await updateEndpoint(ep.endpoint.id, { status: "paused" });
    await setStatus((await makeContact()).id, "unsubscribed");
    expect(await db.select().from(webhookDeliveries)).toHaveLength(0);
    expect(await sendPing(ep.endpoint.id)).toEqual({ ok: true });
    await deliverRound();
    expect(got().map((r) => r.body.type)).toEqual(["ping"]);
  });

  it("an address that drips its answer is cut off in time", async () => {
    const { createServer } = await import("node:http");
    const slow = createServer((_req, res) => {
      res.writeHead(200);
      const t = setInterval(() => res.write("x"), 100);
      res.on("close", () => clearInterval(t));
    });
    await new Promise<void>((r) => slow.listen(0, "127.0.0.1", r));
    try {
      const port = (slow.address() as { port: number }).port;
      const started = Date.now();
      const r = await postJson(`http://127.0.0.1:${port}/`, "{}", {}, 700);
      expect(Date.now() - started).toBeLessThan(3000);
      expect(r.error).toMatch(/No answer within/);
    } finally {
      slow.closeAllConnections();
      slow.close();
    }
  });

  it("a delivery that cannot even be prepared is noted and in the end given up, not retried for ever", async () => {
    const ep = await endpoint(["contact.unsubscribed"]);
    const { webhookEndpoints } = await import("@/db/schema");
    await db.update(webhookEndpoints).set({ secret: "not-an-encrypted-secret" });
    await emit("contact.unsubscribed", { contact: null });
    await expect(deliverRound()).resolves.toBe(1);
    let [d] = await listDeliveries(ep.endpoint.id);
    expect(d).toMatchObject({ status: "waiting", attempts: 1, error: expect.any(String) });
    for (let i = 1; i < MAX_ATTEMPTS; i++) await deliverRound({ now: later(60 * 24 * i) });
    [d] = await listDeliveries(ep.endpoint.id);
    expect(d.status).toBe("failed");
    expect(got()).toHaveLength(0);
  });

  it("puts back a delivery whose worker died", async () => {
    const ep = await endpoint(["contact.unsubscribed"]);
    await emit("contact.unsubscribed", { contact: null });
    await db.update(webhookDeliveries).set({ status: "sending", claimedAt: new Date(Date.now() - 10 * 60_000) });
    await recoverDeliveries();
    await deliverRound();
    expect((await listDeliveries(ep.endpoint.id))[0].status).toBe("delivered");
  });

  it("a new secret replaces the old one at once", async () => {
    const ep = await endpoint(["contact.unsubscribed"]);
    expect(await revealSecret(ep.endpoint.id)).toBe(ep.secret);
    const fresh = await rotateSecret(ep.endpoint.id);
    expect(fresh).not.toBe(ep.secret);
    await emit("contact.unsubscribed", { contact: null });
    await deliverRound();
    const req = got()[0];
    const [, t, v1] = /^t=(\d+),v1=(\w+)$/.exec(String(req.headers["inboxmill-signature"]))!;
    expect(createHmac("sha256", fresh!).update(`${t}.${req.raw.toString()}`).digest("hex")).toBe(v1);
    expect((await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.endpointId, ep.endpoint.id)))[0].status).toBe("delivered");
  });
});
