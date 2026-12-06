import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { agentKeys } from "@/db/schema";

export type AgentAccess = "read" | "prepare";
export type AgentKey = { id: string; name: string; prefix: string; access: AgentAccess; createdAt: Date; lastUsedAt: Date | null; revokedAt: Date | null };

const SHAPE = /^imk_[A-Za-z0-9_-]{43}$/;
const hashOf = (secret: string) => createHash("sha256").update(secret).digest("hex");
const pick = (r: typeof agentKeys.$inferSelect): AgentKey => ({ id: r.id, name: r.name, prefix: r.prefix, access: r.access, createdAt: r.createdAt, lastUsedAt: r.lastUsedAt, revokedAt: r.revokedAt });

/** Creates a key. The secret is returned here once and can never be read again. */
export async function createKey(input: { name: string; access: AgentAccess }): Promise<{ key: AgentKey; secret: string }> {
  const name = input.name.trim().slice(0, 100);
  if (!name) throw new Error("Give the key a name.");
  const secret = `imk_${randomBytes(32).toString("base64url")}`;
  const [row] = await db.insert(agentKeys).values({ name, access: input.access, prefix: secret.slice(0, 8), hash: hashOf(secret) }).returning();
  return { key: pick(row), secret };
}

/** The key this secret belongs to, or null when it is unknown, malformed or revoked. */
export async function verifyKey(secret: string | null | undefined): Promise<AgentKey | null> {
  if (!secret || !SHAPE.test(secret)) return null;
  const [row] = await db.select().from(agentKeys).where(and(eq(agentKeys.hash, hashOf(secret)), isNull(agentKeys.revokedAt)));
  if (!row) return null;
  // Once a minute is enough to show "last used" without a write on every request.
  if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 60_000) {
    const now = new Date();
    await db.update(agentKeys).set({ lastUsedAt: now }).where(eq(agentKeys.id, row.id));
    row.lastUsedAt = now;
  }
  return pick(row);
}

export async function revokeKey(id: string): Promise<void> {
  await db.update(agentKeys).set({ revokedAt: new Date() }).where(and(eq(agentKeys.id, id), isNull(agentKeys.revokedAt)));
}

/** Newest first, revoked ones included. */
export async function listKeys(): Promise<AgentKey[]> {
  return (await db.select().from(agentKeys).orderBy(desc(agentKeys.createdAt))).map(pick);
}
