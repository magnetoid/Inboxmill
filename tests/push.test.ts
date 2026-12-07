import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { flowRuns, messages, pushSubscriptions } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { upsertContact } from "@/lib/contacts/service";
import { addSite } from "@/lib/site/sites";
import { identify } from "@/lib/site/events";
import { resetSiteLimits } from "@/lib/site/limit";
import { savePushSubscription, setPushSender, vapidPublicKey, type PushJob } from "@/lib/channels/push";
import { createFlow, setFlowStatus, updateFlow } from "@/lib/flows/service";
import { advanceFlows } from "@/lib/flows/engine";
import { GET as getKey, POST as postSub } from "@/app/api/site/push/route";
import { GET as getWorker } from "@/app/inboxmill-sw.js/route";
import { stopBoss } from "@/lib/queue";

const V = "11111111-1111-4111-8111-111111111111";
const V2 = "22222222-2222-4222-8222-222222222222";
// Far ahead on purpose: people enter a flow at the real time, so a date that has passed would never be due.
const NOON = new Date("2099-12-07T12:00:00Z");
const sub = (n: number) => ({ endpoint: `https://updates.push.services.mozilla.com/wpush/v2/${n}`, keys: { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" } });

describe("web push", () => {
  let sent: PushJob[];
  let gone: string[];
  beforeEach(async () => {
    await resetDb();
    resetSiteLimits();
    await addSite("shop.example.com");
    sent = [];
    gone = [];
    setPushSender(async (job) => {
      if (gone.includes(job.endpoint)) return { ok: false, gone: true };
      sent.push(job);
      return { ok: true };
    });
  });
  afterAll(async () => {
    setPushSender(null);
    await stopBoss();
  });
  const save = (v: string, n: number, url = "https://shop.example.com/") => savePushSubscription({ visitorId: v, url, subscription: sub(n) });
  async function pushFlow() {
    const f = await createFlow({ name: "Ping", trigger: { type: "tag_added", tag: "ping" } });
    await updateFlow(f.id, { steps: [{ type: "push", title: "Hello {{first_name|there}}", text: "New teas are in.", url: "https://shop.example.com/new" }] });
    expect(await setFlowStatus(f.id, "live")).toEqual({ ok: true });
  }

  it("makes one key pair and hands out only the public half", async () => {
    const key = await vapidPublicKey();
    expect(key).toMatch(/^[A-Za-z0-9_-]{80,90}$/);
    expect(await vapidPublicKey()).toBe(key);
    const res = await getKey();
    expect(await res.json()).toEqual({ key });
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    const stored = JSON.stringify((await db.execute("select value from settings where key = 'vapid'")).rows);
    expect(stored).toContain(key);
    expect(stored).toMatch(/"privateKey":"[^"]+\.[^"]+\.[^"]+"/); // encrypted, not the bare key
    const sw = await getWorker();
    expect(sw.headers.get("content-type")).toContain("javascript");
    expect(await sw.text()).toContain("showNotification");
  });

  it("keeps a browser's subscription only from the owner's sites and only when well formed", async () => {
    expect(await save(V, 1)).toEqual({ ok: true });
    expect(await save(V, 1)).toEqual({ ok: true }); // the same browser again
    expect(await db.select().from(pushSubscriptions)).toHaveLength(1);
    expect((await save(V, 2, "https://evil.example.org/")).ok).toBe(false);
    expect((await savePushSubscription({ visitorId: V, url: "https://shop.example.com/", subscription: { endpoint: "http://10.0.0.1/internal", keys: sub(1).keys } })).ok).toBe(false);
    expect((await savePushSubscription({ visitorId: V, url: "https://shop.example.com/", subscription: { endpoint: "https://push.example.net/x", keys: { p256dh: "<script>", auth: "" } } })).ok).toBe(false);
    expect((await savePushSubscription({ visitorId: V, url: "https://shop.example.com/", subscription: { endpoint: "https://intranet.example.net/send/9", keys: sub(1).keys } })).ok).toBe(false); // not a browser maker's push service
    expect((await savePushSubscription({ visitorId: "nope", url: "https://shop.example.com/", subscription: sub(3) })).ok).toBe(false);
    expect(await db.select().from(pushSubscriptions)).toHaveLength(1);
    const req = (body: unknown) => new Request("http://localhost:3999/api/site/push", { method: "POST", headers: { "x-forwarded-for": "203.0.113.9" }, body: JSON.stringify(body) });
    expect((await postSub(req({ v: V2, url: "https://shop.example.com/a", sub: sub(4) }))).status).toBe(204);
    expect((await postSub(req("junk"))).status).toBe(204);
    expect(await db.select().from(pushSubscriptions)).toHaveLength(2);
  });

  it("a push step reaches every browser of the contact, once, and nobody else", async () => {
    await pushFlow();
    const mia = await makeContact({ email: "mia@example.com", firstName: "Mia" });
    const other = await makeContact({ email: "other@example.com" });
    await save(V, 1);
    await save(V, 2);
    await save(V2, 3); // a stranger's browser
    await identify(V, mia.id);
    await upsertContact({ email: mia.email, tags: ["ping"] });
    await upsertContact({ email: other.email, tags: ["ping"] });
    await Promise.all([advanceFlows(NOON), advanceFlows(NOON)]);
    await db.update(flowRuns).set({ status: "waiting", step: 0, heldUntil: null });
    await advanceFlows(NOON);
    expect(sent.map((j) => [j.endpoint, j.payload.title, j.payload.text, j.payload.url]).sort()).toEqual([
      ["https://updates.push.services.mozilla.com/wpush/v2/1", "Hello Mia", "New teas are in.", "https://shop.example.com/new"],
      ["https://updates.push.services.mozilla.com/wpush/v2/2", "Hello Mia", "New teas are in.", "https://shop.example.com/new"],
    ]);
    expect((await db.select().from(messages)).map((m) => [m.channel, m.status, m.contactId])).toEqual([["push", "sent", mia.id]]);
  });

  it("forgets a browser the push service says is gone", async () => {
    await pushFlow();
    const mia = await makeContact({ email: "mia@example.com" });
    await save(V, 1);
    await save(V, 2);
    await identify(V, mia.id);
    gone = ["https://updates.push.services.mozilla.com/wpush/v2/1"];
    await upsertContact({ email: mia.email, tags: ["ping"] });
    await advanceFlows(NOON);
    expect(sent.map((j) => j.endpoint)).toEqual(["https://updates.push.services.mozilla.com/wpush/v2/2"]);
    expect((await db.select().from(pushSubscriptions)).map((s) => s.endpoint)).toEqual(["https://updates.push.services.mozilla.com/wpush/v2/2"]);
  });
});
