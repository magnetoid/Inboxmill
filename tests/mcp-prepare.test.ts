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
import { WAITING } from "@/lib/campaigns/service";
import { stopBoss } from "@/lib/queue";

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
    await db.insert(user).values({ id: "owner", name: "Owner", email: OWNER });
  });
  afterEach(async () => {
    await smtp?.stop();
    smtp = undefined;
  });
  afterAll(stopBoss);

  it("refuses every change with a read-only key", async () => {
    const reader = await connect((await createKey({ name: "Reader", access: "read" })).secret);
    const r = await call(reader, "create_campaign", { name: "Sneaky" });
    expect(r.ok).toBe(false);
    expect(r.text).toBe("This key is read only.");
    expect(await db.select().from(campaigns)).toHaveLength(0);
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
      expect(r.text.length).toBeLessThan(2000);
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
});
