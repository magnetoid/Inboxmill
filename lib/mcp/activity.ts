import { desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { agentActions, agentKeys } from "@/db/schema";

/** Notes one thing a key did. Never throws: a failed note must not fail the agent's work. */
export async function recordAction(a: { keyId: string; tool: string; summary: string; ok: boolean; error?: string }): Promise<void> {
  try {
    await db.insert(agentActions).values({ keyId: a.keyId, tool: a.tool.slice(0, 100), summary: a.summary.slice(0, 300), ok: a.ok, error: a.error?.slice(0, 500) ?? null });
  } catch (e) {
    console.error("[mcp] could not record an action:", e instanceof Error ? e.message : e);
  }
}

export type AgentAction = { id: string; keyName: string; tool: string; summary: string; ok: boolean; error: string | null; createdAt: Date };

/** Latest actions first. */
export async function listActions(opts: { keyId?: string; limit?: number } = {}): Promise<AgentAction[]> {
  const q = db
    .select({ id: agentActions.id, keyName: agentKeys.name, tool: agentActions.tool, summary: agentActions.summary, ok: agentActions.ok, error: agentActions.error, createdAt: agentActions.createdAt })
    .from(agentActions)
    .innerJoin(agentKeys, eq(agentKeys.id, agentActions.keyId))
    .where(opts.keyId ? eq(agentActions.keyId, opts.keyId) : undefined)
    .orderBy(desc(agentActions.createdAt), desc(agentActions.id))
    .limit(Math.max(1, Math.min(500, opts.limit ?? 200)));
  return q;
}

export async function pruneActions(olderThanDays = 90): Promise<number> {
  const res = await db.execute(sql`delete from agent_actions where created_at < now() - make_interval(days => ${olderThanDays})`);
  return res.rowCount ?? 0;
}
