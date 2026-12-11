import { and, eq } from "drizzle-orm";
import { hashPassword } from "better-auth/crypto";
import { controlDb } from "@/db";
import { account, session, user } from "@/db/schema";
import { recordAudit } from "./audit";
import { m } from "./i18n/translate";

/**
 * Sets a password without email, for scripts/reset-password.ts on the server.
 * Uses Better Auth's own hash, and signs the person out everywhere.
 */
export async function setPasswordByEmail(email: string, password: string): Promise<{ ok: true; name: string } | { error: string }> {
  if (password.length < 10) return { error: m("Use a password of at least 10 characters.") };
  const [u] = await controlDb.select({ id: user.id, name: user.name }).from(user).where(eq(user.email, email.trim().toLowerCase()));
  if (!u) return { error: m("No account uses this email.") };
  const hash = await hashPassword(password);
  const done = await controlDb.transaction(async (tx) => {
    const rows = await tx.update(account).set({ password: hash, updatedAt: new Date() }).where(and(eq(account.userId, u.id), eq(account.providerId, "credential"))).returning({ id: account.id });
    if (rows.length) await tx.delete(session).where(eq(session.userId, u.id));
    return rows.length > 0;
  });
  if (!done) return { error: m("This account has no password to change.") };
  await recordAudit({ kind: "system" }, "password.reset", u.id, `A new password was set on the server for ${email.trim().toLowerCase()}`);
  return { ok: true, name: u.name };
}
