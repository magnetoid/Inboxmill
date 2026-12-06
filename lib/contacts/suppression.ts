import { eq } from "drizzle-orm";
import { db, type Tx } from "@/db";
import { suppressions } from "@/db/schema";

export type SuppressionReason = "unsubscribed" | "bounced" | "complained";
type Conn = typeof db | Tx;

/** Records that an address must not be emailed. A complaint is never downgraded to a weaker reason. */
export async function addSuppression(email: string, reason: SuppressionReason, campaignId?: string | null, conn: Conn = db) {
  const e = email.trim().toLowerCase();
  const [existing] = await conn.select().from(suppressions).where(eq(suppressions.email, e));
  if (existing?.reason === "complained") return;
  await conn
    .insert(suppressions)
    .values({ email: e, reason, campaignId: campaignId ?? null })
    .onConflictDoUpdate({ target: suppressions.email, set: { reason, campaignId: campaignId ?? null } });
}

export async function removeSuppression(email: string, conn: Conn = db) {
  await conn.delete(suppressions).where(eq(suppressions.email, email.trim().toLowerCase()));
}

export async function getSuppression(email: string, conn: Conn = db) {
  const [row] = await conn.select().from(suppressions).where(eq(suppressions.email, email.trim().toLowerCase()));
  return row ?? null;
}

export async function isSuppressed(email: string, conn: Conn = db): Promise<boolean> {
  return (await getSuppression(email, conn)) !== null;
}
