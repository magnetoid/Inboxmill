// What an agent prepared and only the owner may let happen. An agent files a request; the owner sees it
// and approves exactly what they saw. If the thing changed in between, the approval does not hold.
import { createHash } from "node:crypto";
import { and, count, eq, inArray } from "drizzle-orm";
import { db, type Db, type Tx } from "@/db";
import { approvals } from "@/db/schema";
import { recordAudit, type Actor } from "@/lib/audit";
import { m } from "@/lib/i18n/translate";

export type Approval = typeof approvals.$inferSelect;
type R = { ok: true } | { ok: false; error: string };

const GONE = m("This request is no longer waiting.");
const CHANGED = m("This changed after you opened it. Look at it again before you approve.");
const open = ["pending", "applying"];

const ordered = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(ordered) : v instanceof Date ? v.toISOString() : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, ordered(x)])) : v;

/** A fingerprint of everything the owner must have seen. Key order does not matter. */
export const fingerprint = (what: unknown): string => createHash("sha256").update(JSON.stringify(ordered(what))).digest("hex");

export async function requestApproval(input: { kind: string; subjectId: string; summary: string; seen: unknown; keyId: string; note?: string }, on: Db | Tx = db): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const [row] = await on
    .insert(approvals)
    .values({ kind: input.kind, subjectId: input.subjectId, summary: input.summary.slice(0, 500), seenHash: fingerprint(input.seen), requestedByKeyId: input.keyId, note: input.note?.trim().slice(0, 500) || null })
    .onConflictDoNothing()
    .returning({ id: approvals.id });
  return row ? { ok: true, id: row.id } : { ok: false, error: m("This already waits for the owner.") };
}

export async function openApproval(kind: string, subjectId: string): Promise<Approval | null> {
  const [row] = await db.select().from(approvals).where(and(eq(approvals.kind, kind), eq(approvals.subjectId, subjectId), inArray(approvals.status, open)));
  return row ?? null;
}

export async function waitingApprovals(): Promise<number> {
  const [{ n }] = await db.select({ n: count() }).from(approvals).where(eq(approvals.status, "pending"));
  return n;
}

/**
 * The owner says yes. `seenHash` is what their screen showed, `current` what it would show now.
 * `apply` does the thing. If it fails, the request keeps waiting and carries the reason.
 */
export async function approve(id: string, opts: { seenHash: string; current: unknown; actor: Actor; apply: () => Promise<R> }): Promise<R> {
  const now = fingerprint(opts.current);
  // Taken first, so two clicks cannot do it twice.
  const [taken] = await db.update(approvals).set({ status: "applying" }).where(and(eq(approvals.id, id), eq(approvals.status, "pending"))).returning();
  if (!taken) return { ok: false, error: GONE };
  let r: R;
  if (opts.seenHash !== taken.seenHash || now !== taken.seenHash) r = { ok: false, error: CHANGED };
  else {
    try {
      r = await opts.apply();
    } catch (e) {
      console.error("[approval] could not apply:", e instanceof Error ? e.message : e);
      r = { ok: false, error: m("Something went wrong. Nothing was approved.") };
    }
  }
  if (!r.ok) {
    await db.update(approvals).set({ status: "pending", error: r.error }).where(and(eq(approvals.id, id), eq(approvals.status, "applying")));
    return r;
  }
  await db.update(approvals).set({ status: "approved", error: null, decidedBy: opts.actor.id ?? null, decidedAt: new Date() }).where(eq(approvals.id, id));
  await recordAudit(opts.actor, "approval.approved", id, taken.summary);
  return r;
}

/** The owner says no. The reason is kept for the agent to read. */
export async function decline(id: string, reason: string, actor: Actor): Promise<Approval | null> {
  const [row] = await db
    .update(approvals)
    .set({ status: "declined", reason: reason.trim().slice(0, 500) || m("Declined."), decidedBy: actor.id ?? null, decidedAt: new Date() })
    .where(and(eq(approvals.id, id), eq(approvals.status, "pending")))
    .returning();
  if (row) await recordAudit(actor, "approval.declined", id, row.summary);
  return row ?? null;
}

/** The agent takes its own request back. */
export async function withdraw(id: string, keyId: string): Promise<Approval | null> {
  const [row] = await db
    .update(approvals)
    .set({ status: "withdrawn", decidedAt: new Date() })
    .where(and(eq(approvals.id, id), eq(approvals.requestedByKeyId, keyId), eq(approvals.status, "pending")))
    .returning();
  return row ?? null;
}

/** A revoked key's requests are over. */
export async function declineAllFrom(keyId: string, on: Db | Tx = db): Promise<void> {
  await on
    .update(approvals)
    .set({ status: "declined", reason: m("The key that asked for this was revoked."), decidedAt: new Date() })
    .where(and(eq(approvals.requestedByKeyId, keyId), eq(approvals.status, "pending")));
}
