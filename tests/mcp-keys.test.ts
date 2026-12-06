import { beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { agentActions, agentKeys } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { createKey, listKeys, revokeKey, verifyKey } from "@/lib/mcp/keys";
import { listActions, pruneActions, recordAction } from "@/lib/mcp/activity";

describe("agent keys", () => {
  beforeEach(resetDb);

  it("gives the secret once and stores only its hash", async () => {
    const { key, secret } = await createKey({ name: "Janus", access: "prepare" });
    expect(secret).toMatch(/^imk_[A-Za-z0-9_-]{43}$/);
    expect(key.prefix).toBe(secret.slice(0, 8));
    const [row] = await db.select().from(agentKeys).where(eq(agentKeys.id, key.id));
    expect(row.hash).not.toBe(secret);
    expect(JSON.stringify(row)).not.toContain(secret);
  });

  it("accepts the right key and nothing else", async () => {
    const { key, secret } = await createKey({ name: "Reader", access: "read" });
    expect((await verifyKey(secret))?.id).toBe(key.id);
    const last = secret.at(-1) === "A" ? "B" : "A";
    expect(await verifyKey(secret.slice(0, -1) + last)).toBeNull();
    for (const bad of [null, undefined, "", "Bearer x", "imk_", "x".repeat(5000)]) expect(await verifyKey(bad)).toBeNull();
  });

  it("notes when a key was last used", async () => {
    const { key, secret } = await createKey({ name: "Reader", access: "read" });
    await verifyKey(secret);
    const [row] = await db.select().from(agentKeys).where(eq(agentKeys.id, key.id));
    expect(row.lastUsedAt).toBeInstanceOf(Date);
  });

  it("a revoked key stops working but stays in the list", async () => {
    const { key, secret } = await createKey({ name: "Old", access: "prepare" });
    await revokeKey(key.id);
    expect(await verifyKey(secret)).toBeNull();
    const all = await listKeys();
    expect(all).toHaveLength(1);
    expect(all[0].revokedAt).toBeInstanceOf(Date);
  });
});

describe("agent activity", () => {
  beforeEach(resetDb);

  it("records what a key did, with a short summary", async () => {
    const { key } = await createKey({ name: "Janus", access: "prepare" });
    await recordAction({ keyId: key.id, tool: "get_contact", summary: "x".repeat(1000), ok: true });
    await recordAction({ keyId: key.id, tool: "get_contact", summary: "id 1", ok: false, error: "No contact with that id." });
    const rows = await listActions();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ keyName: "Janus", tool: "get_contact", ok: false, error: "No contact with that id." });
    expect(rows[1].summary).toHaveLength(300);
    expect(await listActions({ keyId: "00000000-0000-4000-8000-000000000000" })).toHaveLength(0);
  });

  it("never throws, so a broken record cannot break a tool", async () => {
    await expect(recordAction({ keyId: "not-a-uuid", tool: "t", summary: "s", ok: true })).resolves.toBeUndefined();
  });

  it("forgets actions older than 90 days", async () => {
    const { key } = await createKey({ name: "Janus", access: "prepare" });
    await recordAction({ keyId: key.id, tool: "old", summary: "", ok: true });
    await recordAction({ keyId: key.id, tool: "recent", summary: "", ok: true });
    await db.execute(sql`update agent_actions set created_at = now() - interval '91 days' where tool = 'old'`);
    await db.execute(sql`update agent_actions set created_at = now() - interval '89 days' where tool = 'recent'`);
    expect(await pruneActions()).toBe(1);
    expect((await db.select().from(agentActions)).map((r) => r.tool)).toEqual(["recent"]);
  });
});
