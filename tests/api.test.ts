import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { agentActions, campaigns, contacts, customEvents } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { createKey, revokeKey } from "@/lib/mcp/keys";
import { resetRateLimit } from "@/lib/mcp/rate-limit";
import { ALL_TOOLS } from "@/lib/mcp/server";
import { ROUTES } from "@/lib/api/routes";
import { createCampaign } from "@/lib/campaigns/service";
import { saveProvider } from "@/lib/providers";
import { startFakeSmtp } from "./helpers/smtp";
import { DELETE, GET, PATCH, POST, PUT } from "@/app/api/v1/[...path]/route";
import { stopBoss } from "@/lib/queue";

const BASE = "http://localhost:3999/api/v1";
const HANDLERS = { GET, POST, PATCH, PUT, DELETE };
type M = keyof typeof HANDLERS;

async function api(method: M, path: string, opts: { key?: string; body?: unknown; raw?: string } = {}) {
  const url = `${BASE}${path}`;
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.key) headers.authorization = `Bearer ${opts.key}`;
  const body = opts.raw ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body));
  const req = new Request(url, { method, headers, body: method === "GET" ? undefined : body });
  const parts = new URL(url).pathname.replace(/^\/api\/v1\//, "").split("/").map(decodeURIComponent);
  const res = await HANDLERS[method](req, { params: Promise.resolve({ path: parts }) });
  return { status: res.status, headers: res.headers, body: await res.json() };
}

let read: string;
let prep: string;
beforeEach(async () => {
  await resetDb();
  resetRateLimit();
  read = (await createKey({ name: "Reader", access: "read" })).secret;
  prep = (await createKey({ name: "Shop system", access: "prepare" })).secret;
});
afterAll(stopBoss);

describe("the REST API", () => {
  it("every route leads to a tool that exists", () => {
    const names = new Set(ALL_TOOLS.map((t) => t.name));
    expect(ROUTES.filter((r) => !names.has(r.tool))).toEqual([]);
    const seen = ROUTES.map((r) => `${r.method} ${r.path}`);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("answers only with a valid key, the same way for a missing, wrong and revoked one", async () => {
    expect((await api("GET", "/contacts")).status).toBe(401);
    expect((await api("GET", "/contacts", { key: "imk_nope" })).status).toBe(401);
    const k = await createKey({ name: "Old", access: "read" });
    await revokeKey(k.key.id);
    const r = await api("GET", "/contacts", { key: k.secret });
    expect(r.status).toBe(401);
    expect(r.headers.get("www-authenticate")).toBe("Bearer");
  });

  it("lists, finds and reads contacts, with numbers in the query read as numbers", async () => {
    const c = await makeContact({ email: "ana@example.com", firstName: "Ana" });
    await makeContact({ email: "bo@example.com" });
    const all = await api("GET", "/contacts?page=1", { key: read });
    expect(all.status).toBe(200);
    expect(all.body.total).toBe(2);
    expect((await api("GET", "/contacts?query=ana", { key: read })).body.contacts.map((x: { email: string }) => x.email)).toEqual(["ana@example.com"]);
    expect((await api("GET", `/contacts/${c.id}`, { key: read })).body).toMatchObject({ id: c.id, email: "ana@example.com" });
    expect((await api("GET", "/contacts/6d1f7d1e-0000-4000-8000-000000000000", { key: read })).status).toBe(404);
    expect((await api("GET", "/contacts/not-an-id", { key: read })).status).toBe(400);
    expect((await api("GET", "/contacts?colour=red", { key: read })).status).toBe(400);
    for (const k of ["constructor", "toString", "__proto__"]) expect((await api("GET", `/contacts?${k}=x`, { key: read })).status, k).toBe(400);
  });

  it("a read key cannot change anything; a prepare key adds and changes contacts", async () => {
    const no = await api("POST", "/contacts", { key: read, body: { email: "cy@example.com", consent: true } });
    expect(no.status).toBe(403);
    expect(await db.select().from(contacts)).toHaveLength(0);
    expect((await api("POST", "/contacts", { key: prep, body: { email: "cy@example.com" } })).status).toBe(422); // consent missing
    const yes = await api("POST", "/contacts", { key: prep, body: { email: "cy@example.com", first_name: "Cy", consent: true, tags: ["vip"] } });
    expect(yes.status).toBe(200);
    const id = yes.body.contact.id;
    expect((await api("PATCH", `/contacts/${id}`, { key: prep, body: { last_name: "Ng" } })).body.last_name).toBe("Ng");
    expect((await api("PUT", `/contacts/${id}/tags`, { key: prep, body: { tags: ["a", "b"] } })).body.tags).toEqual(["a", "b"]);
    expect((await api("POST", `/contacts/${id}/unsubscribe`, { key: prep })).body.status).toBe("unsubscribed");
    // Calls through the API show in the key's activity, marked as such.
    expect((await db.select().from(agentActions)).map((a) => a.tool)).toContain("api: add_contact");
  });

  it("a campaign can be prepared and its send asked for, but never sent", async () => {
    const smtp = await startFakeSmtp();
    try {
      await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
      await makeContact({ email: "reader@example.com" });
      const made = await api("POST", "/campaigns", { key: prep, body: { name: "Winter" } });
      expect(made.status).toBe(200);
      const id = made.body.id;
      const blocks = [{ type: "text", text: "Hello" }];
      expect((await api("PATCH", `/campaigns/${id}`, { key: prep, body: { subject: "Hello", blocks } })).status).toBe(200);
      const asked = await api("POST", `/campaigns/${id}/send-request`, { key: prep, body: { note: "Winter sale" } });
      expect(asked).toMatchObject({ status: 200, body: { status: "awaiting_approval", recipients: 1 } });
      expect((await db.select().from(campaigns).where(eq(campaigns.id, id)))[0].status).toBe("awaiting_approval");
      expect((await api("DELETE", `/campaigns/${id}/send-request`, { key: prep })).status).toBe(200);
      expect(smtp.messages).toHaveLength(0);
    } finally {
      await smtp.stop();
    }
  });

  it("records an event, keeps it for an address that is not a contact yet, and joins it later", async () => {
    const r = await api("POST", "/events", { key: prep, body: { email: "New@Example.com", name: "Started trial", properties: { plan: "pro" } } });
    expect(r.status).toBe(200);
    expect(r.body.contact_id).toBeNull();
    const c = await makeContact({ email: "new@example.com" });
    const [e] = await db.select().from(customEvents);
    expect(e).toMatchObject({ contactId: c.id, email: "new@example.com", name: "Started trial", properties: { plan: "pro" } });
    const list = await api("GET", `/contacts/${c.id}/events`, { key: read });
    expect(list.body.events.map((x: { name: string }) => x.name)).toEqual(["Started trial"]);
    expect((await api("POST", "/events", { key: prep, body: { email: "a@example.com", name: "x", occurred_at: "2020-01-01T00:00:00Z" } })).status).toBe(422);
    expect((await api("POST", "/events", { key: read, body: { email: "a@example.com", name: "x" } })).status).toBe(403);
  });

  it("an event that lost a race with its contact being added still shows on that contact", async () => {
    const c = await makeContact({ email: "race@example.com" });
    // As if the event was stored, unlinked, just after the contact's own linking ran.
    await db.insert(customEvents).values({ contactId: null, email: "race@example.com", name: "Raced", properties: {}, occurredAt: new Date() });
    const list = await api("GET", `/contacts/${c.id}/events`, { key: read });
    expect(list.body.events.map((x: { name: string }) => x.name)).toEqual(["Raced"]);
  });

  it("says which methods a path takes, and that an unknown path does not exist", async () => {
    const c = await createCampaign("X");
    const wrong = await api("DELETE", `/campaigns/${c.id}`, { key: read });
    expect(wrong.status).toBe(405);
    expect(wrong.headers.get("allow")).toBe("GET, PATCH");
    expect((await api("GET", "/nothing/here", { key: read })).status).toBe(404);
  });

  it("refuses a body that is not a JSON object", async () => {
    expect((await api("POST", "/contacts", { key: prep, raw: "[1,2]" })).status).toBe(400);
    expect((await api("POST", "/contacts", { key: prep, raw: "{oops" })).status).toBe(400);
  });

  it("reaches any tool by name", async () => {
    expect((await api("POST", "/tools/list_tags", { key: read, body: {} })).body).toEqual({ tags: [] });
    expect((await api("POST", "/tools/no_such_tool", { key: read, body: {} })).status).toBe(404);
    expect((await api("GET", "/tools/list_tags", { key: read })).status).toBe(405);
  });

  it("never shows what went wrong inside", async () => {
    const r = await api("GET", "/contacts?query=%00", { key: read });
    expect(JSON.stringify(r.body)).not.toMatch(/syntax|relation|drizzle|select |postgres|stack/i);
  });

  it("limits each key to 120 requests a minute", async () => {
    for (let i = 0; i < 120; i++) await api("GET", "/tags", { key: read });
    const r = await api("GET", "/tags", { key: read });
    expect(r.status).toBe(429);
    expect(r.headers.get("retry-after")).toBe("60");
  });

  it("describes itself without a key", async () => {
    const r = await api("GET", "/openapi.json");
    expect(r.status).toBe(200);
    expect(r.body.openapi).toBe("3.1.0");
    expect(r.body.paths["/contacts/{id}"].get.operationId).toBe("get_contact");
    expect(r.body.paths["/contacts"].post.requestBody.content["application/json"].schema.properties.email).toBeTruthy();
    expect(r.body.paths["/contacts"].get.parameters.map((p: { name: string }) => p.name)).toContain("query");
  });
});
