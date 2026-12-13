import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { declineAllFrom } from "@/lib/approvals";
import { boostsOfRevokedKey } from "@/lib/social/boosts";
import { audiencesOfRevokedKey } from "@/lib/ads/service";
import { reviewRepliesOfRevokedKey } from "@/lib/reviews/service";
import { repliesOfRevokedKey } from "@/lib/social/inbox";
import { draftsOfRevokedKey } from "@/lib/social/posts";
import { agentKeys, campaigns, connectionRequests } from "@/db/schema";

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

/** The key stops working at once. Sends it asked for and nobody approved yet go back to drafts, and connection changes it asked for are declined. */
export async function revokeKey(id: string): Promise<void> {
  await db.transaction(async (tx) => {
    // The key first: a request being filed right now either got in before this or finds the key revoked.
    await tx.update(agentKeys).set({ revokedAt: new Date() }).where(and(eq(agentKeys.id, id), isNull(agentKeys.revokedAt)));
    await draftsOfRevokedKey(id, tx);
    await repliesOfRevokedKey(id, tx);
    await reviewRepliesOfRevokedKey(id, tx);
    await boostsOfRevokedKey(id, tx);
    await audiencesOfRevokedKey(id, tx);
    await declineAllFrom(id, tx);
    await tx
      .update(campaigns)
      .set({ status: "draft", requestedSendAt: null, requestNote: null, requestedAt: null, requestedRecipients: null, declineReason: "The key that asked for this send was revoked." })
      .where(and(eq(campaigns.requestedByKeyId, id), eq(campaigns.status, "awaiting_approval")));
    await tx
      .update(connectionRequests)
      .set({ status: "declined", payload: "", reason: "The key that asked for this was revoked.", decidedAt: new Date() })
      .where(and(eq(connectionRequests.keyId, id), eq(connectionRequests.status, "pending")));
  });
}

/** Newest first, revoked ones included. */
export async function listKeys(): Promise<AgentKey[]> {
  return (await db.select().from(agentKeys).orderBy(desc(agentKeys.createdAt))).map(pick);
}
