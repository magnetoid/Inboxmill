import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { contacts, siteEvents } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { createForm, setFormStatus, updateForm } from "@/lib/site/forms";
import { resetSignupLimits } from "@/lib/site/subscribe";
import { identifyToken, contactActivity } from "@/lib/site/events";
import { resetSiteLimits } from "@/lib/site/limit";
import { GET as getForms } from "@/app/api/site/forms/route";
import { POST as postEvent, OPTIONS as eventOptions } from "@/app/api/site/events/route";
import { POST as postSubscribe } from "@/app/api/site/subscribe/route";
import { GET as getScript } from "@/app/s.js/route";
import { GET as confirmPage, POST as confirmPost } from "@/app/c/[token]/route";
import { signToken } from "@/lib/crypto";
import { stopBoss } from "@/lib/queue";

const V = "11111111-1111-4111-8111-111111111111";
const post = (path: string, body: unknown, ip = "203.0.113.5") =>
  new Request(`http://localhost:3999${path}`, { method: "POST", headers: { "content-type": "text/plain", "x-forwarded-for": ip, origin: "https://shop.example.com" }, body: typeof body === "string" ? body : JSON.stringify(body) });

describe("public website endpoints", () => {
  let formId: string;
  beforeEach(async () => {
    await resetDb();
    resetSignupLimits();
    resetSiteLimits();
    const f = await createForm({ name: "Secret internal name", kind: "popup" });
    await updateForm(f.id, { confirm: false, tags: ["internal-tag"] });
    await setFormStatus(f.id, "live");
    formId = f.id;
  });
  afterAll(stopBoss);

  it("lists live forms for any site, without internal details", async () => {
    await createForm({ name: "Draft", kind: "bar" });
    const res = await getForms();
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    const text = await res.text();
    const body = JSON.parse(text);
    expect(body.forms).toHaveLength(1);
    expect(Object.keys(body.forms[0]).sort()).toEqual(["content", "id", "kind", "trigger"]);
    expect(text).not.toMatch(/Secret internal name|internal-tag/);
  });

  it("serves the script as JavaScript that parses", async () => {
    const res = await getScript();
    expect(res.headers.get("content-type")).toContain("javascript");
    const js = await res.text();
    expect(() => new Function(js)).not.toThrow();
    expect(js).toContain("http://localhost:3999/api/site");
  });

  it("stores an event, and answers a preflight", async () => {
    const res = await postEvent(post("/api/site/events", { v: V, kind: "page_view", url: "https://shop.example.com/teas", title: "Teas" }));
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(await db.select().from(siteEvents)).toHaveLength(1);
    expect((await eventOptions()).status).toBe(204);
  });

  it("answers junk the same way and stores nothing", async () => {
    for (const body of ["not json", "[]", "null", { v: "x", kind: "page_view", url: "https://shop.example.com/" }, { v: V, kind: "drop table", url: "x" }]) {
      expect((await postEvent(post("/api/site/events", body))).status).toBe(204);
    }
    expect((await postEvent(post("/api/site/events", { v: V, kind: "page_view", url: "https://shop.example.com/", title: "x".repeat(20_000) }))).status).toBe(413);
    expect(await db.select().from(siteEvents)).toHaveLength(0);
  });

  it("limits events and signups for each address", async () => {
    const ev = { v: V, kind: "page_view", url: "https://shop.example.com/" };
    for (let i = 0; i < 120; i++) expect((await postEvent(post("/api/site/events", ev))).status).toBe(204);
    expect((await postEvent(post("/api/site/events", ev))).status).toBe(429);
    expect((await postEvent(post("/api/site/events", ev, "203.0.113.99"))).status).toBe(204);
    for (let i = 0; i < 10; i++) expect((await postSubscribe(post("/api/site/subscribe", { form: formId, email: `p${i}@example.com` }))).status).toBe(200);
    expect((await postSubscribe(post("/api/site/subscribe", { form: formId, email: "p11@example.com" }))).status).toBe(429);
    expect(await db.select().from(contacts)).toHaveLength(10);
  });

  it("takes a signup, and answers the same for a known and an unknown address", async () => {
    await makeContact({ email: "known@example.com" });
    const known = await postSubscribe(post("/api/site/subscribe", { form: formId, email: "known@example.com", v: V }));
    const fresh = await postSubscribe(post("/api/site/subscribe", { form: formId, email: "fresh@example.com", first_name: "Fay", v: V }));
    expect([known.status, await known.text()]).toEqual([fresh.status, await fresh.text()]);
    expect(fresh.status).toBe(200);
    expect((await db.select().from(contacts)).map((c) => c.email).sort()).toEqual(["fresh@example.com", "known@example.com"]);
    const bad = await postSubscribe(post("/api/site/subscribe", { form: formId, email: "nope" }));
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "Enter a valid email address." });
  });

  it("a filled trap field looks like success and adds nobody", async () => {
    const res = await postSubscribe(post("/api/site/subscribe", { form: formId, email: "bot@example.com", hp: "http://spam.example" }));
    expect(res.status).toBe(200);
    expect(await db.select().from(contacts)).toHaveLength(0);
  });

  it("joins a visitor to a contact through the token from an email link", async () => {
    const p = await makeContact();
    await postEvent(post("/api/site/events", { v: V, kind: "page_view", url: "https://shop.example.com/", im: signToken({ k: "u", s: p.id }) }));
    expect(await contactActivity(p.id)).toHaveLength(0);
    await postEvent(post("/api/site/events", { v: V, kind: "page_view", url: "https://shop.example.com/x", im: identifyToken(p.id) }));
    expect(await contactActivity(p.id)).toHaveLength(2);
  });

  it("the confirm link asks first, and confirms only on the button", async () => {
    const [c] = await db.insert(contacts).values({ email: "c@example.com", status: "pending", confirmSentAt: new Date() }).returning();
    const token = signToken({ k: "s", s: c.id });
    const params = { params: Promise.resolve({ token }) };
    const page = await confirmPage(new Request("http://localhost:3999/c/x"), params);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Yes, subscribe me");
    expect((await db.select().from(contacts))[0].status).toBe("pending"); // a mail scanner opening the link changes nothing
    const done = await confirmPost(new Request("http://localhost:3999/c/x", { method: "POST" }), params);
    expect(await done.text()).toContain("You are subscribed");
    expect((await db.select().from(contacts))[0].status).toBe("subscribed");
    const bad = await confirmPage(new Request("http://localhost:3999/c/x"), { params: Promise.resolve({ token: "garbage" }) });
    expect(bad.status).toBe(404);
  });
});
