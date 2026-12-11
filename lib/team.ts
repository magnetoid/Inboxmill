import { createHash, randomBytes } from "node:crypto";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { agentKeys, auditLog, invitations, user } from "@/db/schema";
import { openInvitation } from "./auth";
import { recordAudit } from "./audit";
import { getActiveProvider } from "./providers";
import { publicUrl } from "./public-ref";
import { GIVABLE, isRole, ROLE_LABEL, type GivableRole, type Role } from "./roles";

export type Member = { id: string; name: string; email: string; role: Role; createdAt: Date };
export type PendingInvitation = { id: string; email: string; role: GivableRole; expiresAt: Date; createdAt: Date; invitedBy: string | null };
type Actor = { id: string; role: Role };
type R<T = object> = ({ ok: true } & T) | { error: string };

const INVITE_DAYS = 7;
const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const inviteInput = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address."),
  role: z.enum(GIVABLE, { message: "Choose a role." }),
});

export async function listMembers(): Promise<Member[]> {
  const rows = await db.select({ id: user.id, name: user.name, email: user.email, role: user.role, createdAt: user.createdAt }).from(user).orderBy(asc(user.createdAt));
  return rows.map((r) => ({ ...r, role: isRole(r.role) ? r.role : "viewer" }));
}

export async function listInvitations(): Promise<PendingInvitation[]> {
  const rows = await db
    .select({ id: invitations.id, email: invitations.email, role: invitations.role, expiresAt: invitations.expiresAt, createdAt: invitations.createdAt, invitedBy: user.name })
    .from(invitations)
    .leftJoin(user, eq(user.id, invitations.invitedBy))
    .where(openInvitation())
    .orderBy(desc(invitations.createdAt));
  return rows.map((r) => ({ ...r, role: r.role as GivableRole }));
}

/**
 * Makes an invitation and emails the link when a mail provider is connected.
 * The link is returned once, so it can also be copied by hand; only its hash is kept.
 */
export async function invite(by: Actor, raw: { email: string; role: string }): Promise<R<{ link: string; emailed: boolean }>> {
  const parsed = inviteInput.safeParse(raw);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the fields." };
  const { email, role } = parsed.data;
  if ((await db.select({ id: user.id }).from(user).where(eq(user.email, email))).length) return { error: "This person already has an account." };

  const token = randomBytes(32).toString("base64url");
  await db.transaction(async (tx) => {
    // A new invitation replaces any earlier one for the same address.
    await tx.update(invitations).set({ revokedAt: sql`now()` }).where(and(eq(invitations.email, email), openInvitation()));
    await tx.insert(invitations).values({ email, role, tokenHash: hash(token), invitedBy: by.id, expiresAt: sql`now() + make_interval(days => ${INVITE_DAYS})` });
  });
  await recordAudit({ kind: "user", id: by.id }, "member.invited", email, `Invited ${email} as ${ROLE_LABEL[role]}`);

  const link = publicUrl(`/invite/${token}`);
  const emailed = await sendInvitation(email, role, link).catch(() => false);
  return { ok: true, link, emailed };
}

async function sendInvitation(to: string, role: GivableRole, link: string): Promise<boolean> {
  const active = await getActiveProvider();
  if (!active) return false;
  const r = await active.provider.send({
    to,
    subject: "You are invited to Inboxmill",
    html: `<p>You are invited to Inboxmill as ${ROLE_LABEL[role].toLowerCase()}.</p><p><a href="${link}">Make your account</a>. The link works for ${INVITE_DAYS} days.</p>`,
    text: `You are invited to Inboxmill as ${ROLE_LABEL[role].toLowerCase()}.\n\nMake your account here within ${INVITE_DAYS} days:\n${link}`,
    headers: {},
  });
  return r.ok;
}

/** The invitation behind a link, if it can still be used. */
export async function findInvitation(token: string): Promise<{ id: string; email: string; role: GivableRole } | null> {
  if (!token || token.length > 200) return null;
  const [row] = await db
    .select({ id: invitations.id, email: invitations.email, role: invitations.role })
    .from(invitations)
    .where(and(eq(invitations.tokenHash, hash(token)), openInvitation()));
  return row ? { ...row, role: row.role as GivableRole } : null;
}

export async function revokeInvitation(by: Actor, id: string): Promise<void> {
  const [row] = await db.update(invitations).set({ revokedAt: sql`now()` }).where(and(eq(invitations.id, id), openInvitation())).returning({ email: invitations.email });
  if (row) await recordAudit({ kind: "user", id: by.id }, "invitation.revoked", row.email, `Withdrew the invitation for ${row.email}`);
}

/** Why `by` may not change `target`, or null when they may. */
function refuse(by: Actor, target: { id: string; role: Role } | undefined): string | null {
  if (!target) return "This person no longer has an account.";
  if (target.id === by.id) return "You cannot change your own account here.";
  if (target.role === "owner") return "Nobody can change or remove the owner.";
  return null;
}

export async function setRole(by: Actor, memberId: string, role: string): Promise<R> {
  if (!(GIVABLE as readonly string[]).includes(role)) return { error: "Choose admin, editor or viewer." };
  const target = (await listMembers()).find((m) => m.id === memberId);
  const no = refuse(by, target);
  if (no) return { error: no };
  // The role is checked again in the update, so a change to the owner in between is not overwritten.
  const done = await db.update(user).set({ role, updatedAt: new Date() }).where(and(eq(user.id, memberId), sql`${user.role} <> 'owner'`)).returning({ id: user.id });
  if (!done.length) return { error: "Nobody can change or remove the owner." };
  // Someone who may no longer invite should not keep links that make admins.
  if (role !== "admin") await withdrawInvitationsBy(memberId);
  await recordAudit({ kind: "user", id: by.id }, "member.role", memberId, `${target!.email} is now ${ROLE_LABEL[role as GivableRole]}`);
  return { ok: true };
}

/** Removes the account. Their sessions end with it. */
export async function removeMember(by: Actor, memberId: string): Promise<R> {
  const target = (await listMembers()).find((m) => m.id === memberId);
  const no = refuse(by, target);
  if (no) return { error: no };
  await withdrawInvitationsBy(memberId);
  const done = await db.delete(user).where(and(eq(user.id, memberId), sql`${user.role} <> 'owner'`)).returning({ id: user.id });
  if (!done.length) return { error: "Nobody can change or remove the owner." };
  await recordAudit({ kind: "user", id: by.id }, "member.removed", memberId, `Removed ${target!.email}`);
  return { ok: true };
}

async function withdrawInvitationsBy(memberId: string): Promise<void> {
  await db.update(invitations).set({ revokedAt: sql`now()` }).where(and(eq(invitations.invitedBy, memberId), isNull(invitations.acceptedAt), isNull(invitations.revokedAt)));
}

export async function recordJoined(member: { id: string; email: string }, role: Role): Promise<void> {
  await recordAudit({ kind: "user", id: member.id }, "member.joined", member.id, `${member.email} joined as ${ROLE_LABEL[role]}`);
}

export type ActivityRow = { id: string; at: Date; who: string; action: string; summary: string };

/** The latest entries of the activity log, with a readable name for each actor. */
export async function activity(limit = 200): Promise<ActivityRow[]> {
  const rows = await db
    .select({
      id: auditLog.id,
      at: auditLog.createdAt,
      kind: auditLog.actorKind,
      actorId: auditLog.actorId,
      action: auditLog.action,
      summary: auditLog.summary,
      person: user.name,
      key: agentKeys.name,
    })
    .from(auditLog)
    .leftJoin(user, and(eq(auditLog.actorKind, "user"), eq(user.id, auditLog.actorId)))
    .leftJoin(agentKeys, and(eq(auditLog.actorKind, "agent"), sql`${agentKeys.id}::text = ${auditLog.actorId}`))
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    .limit(limit);
  return rows.map((r) => ({
    id: r.id,
    at: r.at,
    action: r.action,
    summary: r.summary,
    who: r.kind === "user" ? r.person ?? "A removed person" : r.kind === "agent" ? (r.key ? `Agent key "${r.key}"` : "An agent key") : "Inboxmill",
  }));
}
