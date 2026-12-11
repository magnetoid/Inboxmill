import { beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { approve, decline, fingerprint, openApproval, requestApproval, waitingApprovals, withdraw } from "@/lib/approvals";
import { createKey, revokeKey } from "@/lib/mcp/keys";
import { resetDb } from "./helpers/db";

const actor = { kind: "user" as const, id: "owner" };
const what = { text: "Hello", at: new Date("2026-12-10T10:00:00Z") };

describe("approvals", () => {
  let keyId: string;
  let subjectId: string;
  let runs: number;
  const apply = async () => (runs++, { ok: true as const });
  const ask = () => requestApproval({ kind: "social_post", subjectId, summary: "Post to X", seen: what, keyId });
  const open = async () => (await openApproval("social_post", subjectId))!;
  beforeEach(async () => {
    await resetDb();
    keyId = (await createKey({ name: "Janus", access: "prepare" })).key.id;
    subjectId = randomUUID();
    runs = 0;
  });

  it("waits once, and runs once even when approved twice at once", async () => {
    expect(await ask()).toMatchObject({ ok: true });
    expect(await ask()).toMatchObject({ ok: false });
    const a = await open();
    const go = () => approve(a.id, { seenHash: a.seenHash, current: what, actor, apply });
    const rs = await Promise.all([go(), go()]);
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    expect(runs).toBe(1);
    expect(await waitingApprovals()).toBe(0);
    expect(await ask()).toMatchObject({ ok: true });
  });
  it("does not hold for something that changed, or that the owner did not see", async () => {
    await ask();
    const a = await open();
    expect(await approve(a.id, { seenHash: a.seenHash, current: { ...what, text: "Other" }, actor, apply })).toMatchObject({ ok: false });
    expect(await approve(a.id, { seenHash: "stale", current: what, actor, apply })).toMatchObject({ ok: false });
    expect(runs).toBe(0);
    expect(await waitingApprovals()).toBe(1);
  });
  it("keeps waiting with the reason when doing it fails", async () => {
    await ask();
    const a = await open();
    const opts = { seenHash: a.seenHash, current: what, actor };
    expect(await approve(a.id, { ...opts, apply: async () => ({ ok: false, error: "No channel." }) })).toEqual({ ok: false, error: "No channel." });
    expect(await approve(a.id, { ...opts, apply: async () => { throw new Error("boom"); } })).toMatchObject({ ok: false });
    expect(await open()).toMatchObject({ status: "pending" });
    expect(await approve(a.id, { ...opts, apply })).toEqual({ ok: true });
  });
  it("can be declined, taken back only by the key that asked, and ends with the key", async () => {
    await ask();
    const other = (await createKey({ name: "Other", access: "prepare" })).key.id;
    expect(await withdraw((await open()).id, other)).toBeNull();
    expect(await withdraw((await open()).id, keyId)).toMatchObject({ status: "withdrawn" });
    await ask();
    expect(await decline((await open()).id, "Not now", actor)).toMatchObject({ status: "declined", reason: "Not now" });
    await ask();
    await revokeKey(keyId);
    expect(await waitingApprovals()).toBe(0);
  });
  it("reads the same thing the same way whatever the order", () => {
    expect(fingerprint({ a: 1, b: { c: [1, 2], d: undefined } })).toBe(fingerprint({ b: { c: [1, 2] }, a: 1 }));
    expect(fingerprint([1, 2])).not.toBe(fingerprint([2, 1]));
  });
});
