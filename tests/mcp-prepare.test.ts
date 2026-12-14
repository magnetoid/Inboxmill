import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, contacts, user } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { startFakeSmtp } from "./helpers/smtp";
import { call, connect } from "./helpers/mcp";
import { createKey } from "@/lib/mcp/keys";
import { resetRateLimit } from "@/lib/mcp/rate-limit";
import { saveProvider } from "@/lib/providers";
import { createCampaign, getCampaign, WAITING } from "@/lib/campaigns/service";
import { approveRequest } from "@/lib/campaigns/approval";
import { POST } from "@/app/api/mcp/route";
import { MCP_URL } from "./helpers/mcp";
import { stopBoss } from "@/lib/queue";
import { emptyFilter } from "@/lib/contacts/filter";
import { upsertSavedFilter } from "@/lib/contacts/saved-filters";

const LEAK = /syntax|relation|drizzle|select |postgres|stack/i;
const OWNER = "owner@example.com";

describe("MCP prepare tools", () => {
  let secret: string;
  let smtp: Awaited<ReturnType<typeof startFakeSmtp>> | undefined;
  const agent = () => connect(secret);
  const provider = async () => {
    smtp = await startFakeSmtp();
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
    return smtp;
  };
  beforeEach(async () => {
    await resetDb();
    resetRateLimit();
    secret = (await createKey({ name: "Janus", access: "prepare" })).secret;
    await db.insert(user).values({ id: "owner", name: "Owner", email: OWNER, role: "owner" });
  });
  afterEach(async () => {
    await smtp?.stop();
    smtp = undefined;
  });
  afterAll(stopBoss);

  it("refuses every change with a read-only key", async () => {
    const reader = await connect((await createKey({ name: "Reader", access: "read" })).secret);
    const p = await makeContact({ email: "keep@example.com", firstName: "Keep" });
    const draft = await createCampaign("Keep me");
    const id = "3f0c2b3e-0000-4000-8000-000000000000";
    const filter = { version: 1, match: "all", conditions: [] };
    const attempts: Record<string, object> = {
      add_contact: { email: "sneak@example.com", consent: true },
      update_contact: { id: p.id, first_name: "Changed" },
      set_contact_tags: { id: p.id, tags: ["x"] },
      unsubscribe_contact: { id: p.id },
      save_filter: { name: "F", filter },
      create_campaign: { name: "Sneaky" },
      update_campaign: { id: draft.id, subject: "Changed" },
      duplicate_campaign: { id: draft.id },
      send_test: { id: draft.id },
      request_send: { id: draft.id },
      withdraw_send_request: { id },
      pause_campaign: { id },
      cancel_schedule: { id },
    };
    const offered = (await reader.listTools()).tools.map((t) => t.name);
    for (const [name, args] of Object.entries(attempts)) {
      expect(offered).toContain(name);
      const r = await call(reader, name, args);
      expect(r.ok, name).toBe(false);
      expect(r.text, name).toBe("This key is read only.");
    }
    expect(await db.select().from(campaigns)).toHaveLength(1);
    expect((await getCampaign(draft.id))?.subject).toBe("");
    const all = await db.select().from(contacts);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ firstName: "Keep", status: "subscribed" });
    expect((await call(reader, "list_filters")).data.filters).toHaveLength(0);
  });

  it("adds a new person only when consent is stated, and notes who added them", async () => {
    const c = await agent();
    const no = await call(c, "add_contact", { email: "new@example.com", first_name: "New" });
    expect(no.ok).toBe(false);
    expect(no.text).toBe("Add consent: true to confirm this person agreed to get email.");
    expect(await db.select().from(contacts)).toHaveLength(0);

    const yes = await call(c, "add_contact", { email: "New@Example.com", first_name: "New", tags: ["vip"], fields: { country: "IE" }, consent: true });
    expect(yes.ok).toBe(true);
    expect(yes.data).toMatchObject({ outcome: "added", contact: { email: "new@example.com", tags: ["vip"], fields: { country: "IE" }, source: "Agent key: Janus, consent stated" } });

    const again = await call(c, "add_contact", { email: "new@example.com", last_name: "Person" });
    expect(again.ok).toBe(true);
    expect(again.data).toMatchObject({ outcome: "updated", contact: { first_name: "New", last_name: "Person", source: "Agent key: Janus, consent stated" } });

    const old = await makeContact({ email: "old@example.com" });
    const upd = await call(c, "add_contact", { email: "old@example.com", last_name: "Timer", consent: true });
    expect(upd.data.contact.source).toBeNull();
    expect(upd.data.contact.id).toBe(old.id);
    expect((await call(c, "add_contact", { email: "not-an-address", consent: true })).text).toBe("Enter a valid email address.");
  });

  it("can unsubscribe but never re-subscribe", async () => {
    const c = await agent();
    const p = await makeContact({ email: "gone@example.com" });
    const u = await call(c, "unsubscribe_contact", { id: p.id });
    expect(u.data.status).toBe("unsubscribed");
    const back = await call(c, "add_contact", { email: "gone@example.com", consent: true });
    expect(back.data.contact.status).toBe("unsubscribed");
    const [row] = await db.select().from(contacts).where(eq(contacts.id, p.id));
    expect(row.status).toBe("unsubscribed");
  });

  it("edits a contact's name, fields and tags", async () => {
    const c = await agent();
    const p = await makeContact({ email: "edit@example.com", firstName: "Ed", lastName: "It", fields: { country: "IE" } });
    const r = await call(c, "update_contact", { id: p.id, last_name: "Ited", fields: { city: "Cork" } });
    expect(r.data).toMatchObject({ first_name: "Ed", last_name: "Ited", fields: { country: "IE", city: "Cork" } });
    const t = await call(c, "set_contact_tags", { id: p.id, tags: ["b", "a"] });
    expect(t.data.tags).toEqual(["a", "b"]);
    expect((await call(c, "update_contact", { id: "3f0c2b3e-0000-4000-8000-000000000000", first_name: "X" })).text).toBe("No contact with that id.");
  });

  it("saves and updates a filter", async () => {
    const c = await agent();
    await makeContact({ tags: ["vip"] });
    const filter = { version: 1, match: "all", conditions: [{ type: "tag", op: "has", tag: "vip" }] };
    const made = await call(c, "save_filter", { name: "VIPs", filter });
    expect(made.data).toMatchObject({ name: "VIPs", people: 1 });
    const renamed = await call(c, "save_filter", { id: made.data.id, name: "Best customers", filter });
    expect(renamed.data.id).toBe(made.data.id);
    expect((await call(c, "list_filters")).data.filters.map((f: { name: string }) => f.name)).toEqual(["Best customers"]);
    expect((await call(c, "save_filter", { name: "Bad", filter: { nope: 1 } })).text).toBe("That is not a valid filter.");
  });

  it("writes a campaign and shows it in the preview", async () => {
    const c = await agent();
    const made = await call(c, "create_campaign", { name: "Spring teas" });
    expect(made.data).toMatchObject({ name: "Spring teas", status: "draft" });
    const id = made.data.id;
    const upd = await call(c, "update_campaign", { id, subject: "Fresh teas, {{first_name|friend}}", blocks: [{ type: "heading", text: "New harvest" }, { type: "text", text: "The first flush is in." }] });
    expect(upd.ok).toBe(true);
    const prev = await call(c, "preview_campaign", { id });
    expect(prev.data.subject).toBe("Fresh teas, Alex");
    expect(prev.data.html).toContain("The first flush is in.");
    const copy = await call(c, "duplicate_campaign", { id });
    expect(copy.data).toMatchObject({ name: "Spring teas (copy)", status: "draft", subject: "Fresh teas, {{first_name|friend}}" });
    expect(copy.data.id).not.toBe(id);
  });

  it("answers oversized and malformed content in plain words", async () => {
    const c = await agent();
    const id = (await call(c, "create_campaign", { name: "Odd" })).data.id;
    for (const args of [{ id, subject: "x".repeat(1_000_000) }, { id, blocks: "nope" }, { id, blocks: [{ type: "button", label: "Go", href: "javascript:alert(1)" }] }, { id, html: "x".repeat(500_001) }, { id, filter: { nope: 1 } }]) {
      const r = await call(c, "update_campaign", args);
      expect(r.ok).toBe(false);
      expect(r.text).not.toMatch(LEAK);
      expect(r.text.length).toBeLessThan(3000);
    }
    const [row] = await db.select().from(campaigns).where(eq(campaigns.id, id));
    expect(row.subject).toBe("");
  });

  it("asks for a send without sending, and locks the campaign until the answer", async () => {
    const c = await agent();
    const mail = await provider();
    await makeContact();
    await makeContact();
    const id = (await call(c, "create_campaign", { name: "Ask" })).data.id;
    expect((await call(c, "request_send", { id })).text).toBe("Add a subject line.");
    await call(c, "update_campaign", { id, subject: "Hello" });

    expect((await call(c, "request_send", { id, send_at: "2020-01-01T00:00:00Z" })).text).toBe("Choose a time in the future.");
    expect((await call(c, "request_send", { id, send_at: "next tuesday" })).ok).toBe(false);
    const asked = await call(c, "request_send", { id, note: "Spring launch" });
    expect(asked.data).toMatchObject({ status: "awaiting_approval", recipients: 2 });
    const [row] = await db.select().from(campaigns).where(eq(campaigns.id, id));
    expect(row).toMatchObject({ status: "awaiting_approval", requestNote: "Spring launch", requestedRecipients: 2 });
    expect(mail.messages).toHaveLength(0);

    expect((await call(c, "update_campaign", { id, subject: "Changed" })).text).toBe(WAITING);
    expect((await call(c, "request_send", { id })).text).toBe(WAITING);
    const back = await call(c, "withdraw_send_request", { id });
    expect(back.data.status).toBe("draft");
    expect((await call(c, "withdraw_send_request", { id })).ok).toBe(false);
    expect((await call(c, "update_campaign", { id, subject: "Changed" })).ok).toBe(true);
    expect(mail.messages).toHaveLength(0);
  });

  it("has no tool that sends, resumes, deletes or imports", async () => {
    const names = (await (await agent()).listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["add_contact", "update_contact", "set_contact_tags", "unsubscribe_contact", "save_filter", "create_campaign", "update_campaign", "duplicate_campaign", "send_test", "request_send", "withdraw_send_request", "pause_campaign", "cancel_schedule"]));
    expect(names.filter((n) => /^(send_campaign|resume|delete|import|approve)/.test(n) || /settings|provider|key/.test(n))).toEqual([]);
  });

  it("sends the test email to the owner only", async () => {
    const c = await agent();
    const id = (await call(c, "create_campaign", { name: "Test me" })).data.id;
    expect((await call(c, "send_test", { id })).text).toBe("Connect a mail provider in Settings first.");
    const mail = await provider();
    await makeContact();
    const r = await call(c, "send_test", { id, to: "someone-else@example.com" });
    expect(r.ok).toBe(true);
    expect(mail.messages.map((m) => m.to)).toEqual([OWNER]);
  });

  it("changing one setting of an A/B test keeps the content of version B, and the preview shows it", async () => {
    const c = await agent();
    const id = (await call(c, "create_campaign", { name: "Two versions" })).data.id;
    const ab = { subject_b: "B", blocks_b: [{ type: "text", text: "Words of B" }] };
    expect((await call(c, "update_campaign", { id, subject: "A", ab_test: ab })).data.ab_test.blocks_b).toHaveLength(1);
    expect((await call(c, "update_campaign", { id, ab_test: { subject_b: "B2", wait_hours: 6 } })).data.ab_test).toMatchObject({ subject_b: "B2", wait_hours: 6, blocks_b: [{ text: "Words of B" }] });
    expect((await call(c, "preview_campaign", { id })).data.version_b).toMatchObject({ subject: "B2", text: expect.stringContaining("Words of B") });
    expect((await call(c, "update_campaign", { id, ab_test: { subject_b: "B2", blocks_b: null } })).data.ab_test.blocks_b).toBeNull();
    // Who sees a block of version B is checked as in version A: real ids, real names.
    const seg = (segment: string) => ({ subject_b: "B", blocks_b: [{ type: "text", text: "Hi", showTo: { name: "Some", filter: { version: 1, match: "all", conditions: [{ type: "segment", op: "in", segment, name: "Everyone" }] } } }] });
    const saved = await upsertSavedFilter({ name: "Only Ireland", filter: emptyFilter() });
    expect(JSON.stringify((await call(c, "update_campaign", { id, ab_test: seg(saved) })).data.ab_test.blocks_b)).toContain("Only Ireland");
    expect(await call(c, "update_campaign", { id, ab_test: seg("99999999-9999-4999-8999-999999999999") })).toMatchObject({ ok: false, text: expect.stringMatching(/no saved filter/i) });
  });

  it("pauses and cancels only where that makes sense", async () => {
    const c = await agent();
    const id = (await call(c, "create_campaign", { name: "Still a draft" })).data.id;
    expect((await call(c, "pause_campaign", { id })).text).toBe("Only a campaign that is sending can be paused.");
    expect((await call(c, "cancel_schedule", { id })).text).toBe("Only a scheduled campaign can be cancelled.");
    await db.update(campaigns).set({ status: "sending" }).where(eq(campaigns.id, id));
    expect((await call(c, "pause_campaign", { id })).data.status).toBe("paused");
    await db.update(campaigns).set({ status: "scheduled", scheduledAt: new Date(Date.now() + 3600_000) }).where(eq(campaigns.id, id));
    expect((await call(c, "cancel_schedule", { id })).data.status).toBe("draft");
  });
  it("cannot change a campaign that is scheduled, or the people on an approved list", async () => {
    const c = await agent();
    await provider();
    const p = await makeContact({ email: "listed@example.com", firstName: "Lia" });
    const id = (await call(c, "create_campaign", { name: "Later" })).data.id;
    await call(c, "update_campaign", { id, subject: "Approved words", blocks: [{ type: "text", text: "Hi {{first_name}} {{fields.note}}" }] });
    await call(c, "request_send", { id, send_at: new Date(Date.now() + 3600_000).toISOString() });
    expect(await approveRequest(id)).toMatchObject({ ok: true, scheduled: true });

    const edit = await call(c, "update_campaign", { id, subject: "Swapped", html: "<p>other</p>", mode: "html", filter: null });
    expect(edit.ok).toBe(false);
    expect(edit.text).toBe("Only a draft can be changed. Cancel the schedule first, then ask for a send again.");
    expect((await getCampaign(id))?.subject).toBe("Approved words");

    const locked = "This person is on the list of an approved campaign that is not finished. Their details cannot be changed until it is sent.";
    expect((await call(c, "update_contact", { id: p.id, fields: { note: "Buy at evil.example" } })).text).toBe(locked);
    expect((await call(c, "add_contact", { email: "listed@example.com", first_name: "Changed", consent: true })).text).toBe(locked);
    const [row] = await db.select().from(contacts).where(eq(contacts.id, p.id));
    expect(row).toMatchObject({ firstName: "Lia", fields: {} });
    // Someone who is not on the list can still be changed.
    const other = await makeContact({ email: "free@example.com" });
    expect((await call(c, "update_contact", { id: other.id, first_name: "Free" })).ok).toBe(true);
  });

  it("takes one message per request, so the rate limit counts every call", async () => {
    const msg = (n: number) => ({ jsonrpc: "2.0", id: n, method: "tools/call", params: { name: "create_campaign", arguments: { name: `Batch ${n}` } } });
    const res = await POST(
      new Request(MCP_URL, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${secret}` },
        body: JSON.stringify([msg(1), msg(2), msg(3)]),
      }),
    );
    expect(res.status).toBe(400);
    expect(await db.select().from(campaigns)).toHaveLength(0);
  });

  it("limits test emails to the owner to ten an hour for each key", async () => {
    const c = await agent();
    const mail = await provider();
    const id = (await call(c, "create_campaign", { name: "Many tests" })).data.id;
    for (let i = 0; i < 10; i++) expect((await call(c, "send_test", { id })).ok).toBe(true);
    const r = await call(c, "send_test", { id });
    expect(r.text).toBe("This key has sent 10 test emails in the last hour. Try again later.");
    expect(mail.messages).toHaveLength(10);
  });
  it("cannot change contact details while a campaign that uses them waits for approval", async () => {
    const c = await agent();
    await provider();
    const p = await makeContact({ email: "wait@example.com", firstName: "Wim" });
    const plainId = (await call(c, "create_campaign", { name: "No fields" })).data.id;
    await call(c, "update_campaign", { id: plainId, subject: "Plain", blocks: [{ type: "text", text: "Same for all." }] });
    await call(c, "request_send", { id: plainId });
    expect((await call(c, "update_contact", { id: p.id, fields: { a: "1" } })).ok).toBe(true);

    const id = (await call(c, "create_campaign", { name: "With fields" })).data.id;
    await call(c, "update_campaign", { id, subject: "Hi", blocks: [{ type: "text", text: "Dear {{first_name}} {{fields.note}}" }] });
    await call(c, "request_send", { id });
    const waiting = "A campaign that uses personal fields waits for the owner's approval. Contact details cannot be changed until the owner decides.";
    expect((await call(c, "update_contact", { id: p.id, fields: { note: "swapped" } })).text).toBe(waiting);
    expect((await call(c, "add_contact", { email: "wait@example.com", first_name: "Swapped" })).text).toBe(waiting);
    await call(c, "withdraw_send_request", { id });
    expect((await call(c, "update_contact", { id: p.id, fields: { note: "fine now" } })).ok).toBe(true);
  });
});
