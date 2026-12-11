import { db } from "@/db";
import { auditLog } from "@/db/schema";

export type Actor = { kind: "user" | "agent" | "system"; id?: string };

/** Keeps who did what. `summary` must never hold a secret. */
export async function recordAudit(actor: Actor, action: string, target: string | null, summary: string): Promise<void> {
  await db.insert(auditLog).values({ actorKind: actor.kind, actorId: actor.id ?? null, action, target, summary: summary.slice(0, 500) });
}
