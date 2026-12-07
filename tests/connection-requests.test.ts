import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { connectionRequests } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { getActiveProviderRow } from "@/lib/providers";
import { getTextSettings } from "@/lib/channels/settings";
import { createKey, revokeKey } from "@/lib/mcp/keys";
import { approveRequest, declineRequest, listRequests } from "@/lib/mcp/connection-requests";
import { call, connect } from "./helpers/mcp";
import { stopBoss } from "@/lib/queue";

const SMTP = { kind: "mail_provider", values: { type: "smtp", host: "127.0.0.1", port: 2525, secure: false, user: "shop", password: "smtp-secret-password", from_name: "Tea Shop", from_email: "shop@example.com", rate_per_second: 5 } };
const TWILIO = { kind: "text_messages", values: { account_sid: "AC" + "b".repeat(32), auth_token: "twilio-secret-token", sms_sender: "+15005550006" } };

describe("an agent asks to change a connection, the owner decides", () => {
  beforeEach(resetDb);
  afterAll(stopBoss);
  const agentWith = async (access: "read" | "prepare" = "prepare") => {
    const k = await createKey({ name: "Janus", access });
    return { id: k.key.id, client: await connect(k.secret) };
  };

  it("changes nothing until the owner approves, and never stores or shows the secret in the clear", async () => {
    const { client } = await agentWith();
    const asked = await call(client, "request_connection_change", SMTP);
    expect(asked.ok).toBe(true);
    expect(asked.data.status).toBe("waiting for the owner");
    expect(asked.text).not.toContain("smtp-secret-password");
    expect(await getActiveProviderRow()).toBeFalsy();

    const [row] = await db.select().from(connectionRequests);
    expect(JSON.stringify(row)).not.toContain("smtp-secret-password");
    const [shown] = await listRequests();
    expect(shown).toMatchObject({ kind: "mail_provider", keyName: "Janus", status: "pending" });
    expect(shown.summary).toMatch(/127\.0\.0\.1/);
    expect(shown.summary).toMatch(/shop@example\.com/);
    expect(JSON.stringify(shown)).not.toContain("smtp-secret-password");

    expect(await approveRequest(shown.id)).toEqual({ ok: true });
    expect(await getActiveProviderRow()).toMatchObject({ kind: "smtp", fromEmail: "shop@example.com", ratePerSecond: 5 });
    expect((await listRequests())[0].status).toBe("approved");
    expect(await approveRequest(shown.id)).toMatchObject({ ok: false }); // only once
    const mine = await call(client, "list_connection_requests");
    expect(mine.data.requests).toMatchObject([{ kind: "mail_provider", status: "approved" }]);
    expect(mine.text).not.toContain("smtp-secret-password");
  });

  it("a declined request changes nothing and the agent can read why", async () => {
    const { client } = await agentWith();
    await call(client, "request_connection_change", TWILIO);
    const [r] = await listRequests();
    expect(r.summary).toMatch(/\+15005550006/);
    await declineRequest(r.id, "Wrong account");
    expect(await getTextSettings()).toBeNull();
    expect(await approveRequest(r.id)).toMatchObject({ ok: false });
    expect((await call(client, "list_connection_requests")).data.requests).toMatchObject([{ status: "declined", reason: "Wrong account" }]);
    expect((await db.select().from(connectionRequests))[0].payload).toBe(""); // the token is not kept
  });

  it("applies an approved Twilio request with the owner's own checks", async () => {
    const { client } = await agentWith();
    await call(client, "request_connection_change", TWILIO);
    expect(await approveRequest((await listRequests())[0].id)).toEqual({ ok: true });
    expect(await getTextSettings()).toMatchObject({ smsFrom: "+15005550006" });
  });

  it("keeps a request waiting, with the reason, when applying it fails", async () => {
    const { client } = await agentWith();
    await call(client, "request_connection_change", { kind: "shop", values: { address: "https://shop.example.com", consumer_key: "ck_x", consumer_secret: "cs_secret_value" } });
    const [r] = await listRequests();
    const out = await approveRequest(r.id);
    expect(out.ok).toBe(false);
    expect((await listRequests())[0].status).toBe("pending");
    expect(JSON.stringify(out)).not.toContain("cs_secret_value");
  });

  it("refuses bad input, a read-only key, a kind it does not offer, and more than three waiting requests", async () => {
    const { client } = await agentWith();
    expect((await call(client, "request_connection_change", { kind: "mail_provider", values: { type: "smtp", host: "", port: 99999 } })).ok).toBe(false);
    expect((await call(client, "request_connection_change", { kind: "agent_access", values: { name: "More power" } } as object)).ok).toBe(false);
    expect((await call((await agentWith("read")).client, "request_connection_change", TWILIO)).ok).toBe(false);
    for (let i = 0; i < 3; i++) expect((await call(client, "request_connection_change", TWILIO)).ok).toBe(true);
    const fourth = await call(client, "request_connection_change", TWILIO);
    expect(fourth.ok).toBe(false);
    expect(fourth.text).toMatch(/waiting/);
    expect(await db.select().from(connectionRequests)).toHaveLength(3);
  });

  it("an agent can take its own request back, and not another key's", async () => {
    const a = await agentWith();
    const b = await agentWith();
    const id = (await call(a.client, "request_connection_change", TWILIO)).data.id as string;
    expect((await call(b.client, "withdraw_connection_request", { id })).ok).toBe(false);
    expect((await call(b.client, "list_connection_requests")).data.requests).toEqual([]);
    expect((await call(a.client, "withdraw_connection_request", { id })).ok).toBe(true);
    expect(await approveRequest(id)).toMatchObject({ ok: false });
  });

  it("a revoked key's waiting requests can no longer be approved", async () => {
    const { id, client } = await agentWith();
    await call(client, "request_connection_change", TWILIO);
    await revokeKey(id);
    const [r] = await listRequests();
    expect(r.status).toBe("declined");
    expect(await approveRequest(r.id)).toMatchObject({ ok: false });
    expect(await getTextSettings()).toBeNull();
  });

  it("the tool names stay clear of the words the older safety test forbids", async () => {
    const names = (await (await agentWith()).client.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["request_connection_change", "list_connection_requests", "withdraw_connection_request"]));
    expect(names.filter((n) => /settings|provider|key|approve/.test(n))).toEqual([]);
  });
});
