import { createHash, randomBytes } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { controlDb, db } from "@/db";
import { agentKeys, auditLog, invitations, user, workspaceMembers } from "@/db/schema";
import { NO_ROLE, openInvitation } from "./auth";
import { currentWorkspace, type Workspace } from "./workspace/context";
import { roleIn } from "./workspace/service";
import { recordAudit } from "./audit";
import { getActiveProvider } from "./providers";
import { publicUrl } from "./public-ref";
import { GIVABLE, isRole, ROLE_LABEL, type GivableRole, type Role } from "./roles";
import { isLocale } from "./i18n/locales";
import { m, makeT, type T } from "./i18n/translate";

export type Member = { id: string; name: string; email: string; role: Role; createdAt: Date };
export type PendingInvitation = { id: string; email: string; role: GivableRole; expiresAt: Date; createdAt: Date; invitedBy: string | null };
type Actor = { id: string; role: Role };
type R<T = object> = ({ ok: true } & T) | { error: string };

const INVITE_DAYS = 7;
const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const inviteInput = z.object({
  email: z.string().trim().toLowerCase().email(m("Enter a valid email address.")),
  role: z.enum(GIVABLE, { message: m("Choose a role.") }),
});

/** Invitations to `ws`. Like accounts, they are kept in the control database. */
const forWorkspace = (ws: Workspace): SQL => (ws.id ? eq(invitations.workspaceId, ws.id) : isNull(invitations.workspaceId));

/** The people of the current workspace. In the default one the role is on the account; elsewhere it is a membership. */
export async function listMembers(): Promise<Member[]> {
  const ws = await currentWorkspace();
  const rows = ws.id
    ? await controlDb
        .select({ id: user.id, name: user.name, email: user.email, role: workspaceMembers.role, createdAt: workspaceMembers.createdAt })
        .from(workspaceMembers)
        .innerJoin(user, eq(user.id, workspaceMembers.userId))
        .where(eq(workspaceMembers.workspaceId, ws.id))
        .orderBy(asc(workspaceMembers.createdAt))
    : await controlDb.select({ id: user.id, name: user.name, email: user.email, role: user.role, createdAt: user.createdAt }).from(user).orderBy(asc(user.createdAt));
  return rows.flatMap((r) => (isRole(r.role) ? [{ ...r, role: r.role }] : []));
}

/** The owner's address, for example to send a test to. */
export async function ownerEmail(): Promise<string | null> {
  return (await listMembers()).find((m) => m.role === "owner")?.email ?? null;
}

export async function listInvitations(): Promise<PendingInvitation[]> {
  const ws = await currentWorkspace();
  const rows = await controlDb
    .select({ id: invitations.id, email: invitations.email, role: invitations.role, expiresAt: invitations.expiresAt, createdAt: invitations.createdAt, invitedBy: user.name })
    .from(invitations)
    .leftJoin(user, eq(user.id, invitations.invitedBy))
    .where(and(forWorkspace(ws), openInvitation()))
    .orderBy(desc(invitations.createdAt));
  return rows.map((r) => ({ ...r, role: r.role as GivableRole }));
}

/**
 * Makes an invitation and emails the link when a mail provider is connected.
 * The link is returned once, so it can also be copied by hand; only its hash is kept.
 */
export async function invite(by: Actor, raw: { email: string; role: string }): Promise<R<{ link: string; emailed: boolean }>> {
  const parsed = inviteInput.safeParse(raw);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? m("Check the fields.") };
  const { email, role } = parsed.data;
  const ws = await currentWorkspace();
  const [existing] = await controlDb.select({ id: user.id, locale: user.locale }).from(user).where(eq(user.email, email));
  if (existing && (await roleIn(ws, existing.id))) return { error: m("This person is already in this workspace.") };

  const token = randomBytes(32).toString("base64url");
  await controlDb.transaction(async (tx) => {
    // A new invitation replaces any earlier one for the same address and workspace.
    await tx.update(invitations).set({ revokedAt: sql`now()` }).where(and(eq(invitations.email, email), forWorkspace(ws), openInvitation()));
    await tx.insert(invitations).values({ email, role, workspaceId: ws.id, tokenHash: hash(token), invitedBy: by.id, expiresAt: sql`now() + make_interval(days => ${INVITE_DAYS})` });
  });
  await recordAudit({ kind: "user", id: by.id }, "member.invited", email, `Invited ${email} as ${ROLE_LABEL[role]}`);

  const link = await publicUrl(`/invite/${token}`);
  // In the language the invited person chose, if they have an account and chose one; else in the inviter's.
  const { catalogFor, getLocale } = await import("./i18n/server");
  const locale = isLocale(existing?.locale) ? existing.locale : await getLocale();
  const emailed = await sendInvitation(email, role, link, ws.id ? ws.name : null, !!existing, makeT(locale, catalogFor(locale))).catch(() => false);
  return { ok: true, link, emailed };
}

async function sendInvitation(to: string, role: GivableRole, link: string, workspace: string | null, hasAccount: boolean, t: T): Promise<boolean> {
  const active = await getActiveProvider();
  if (!active) return false;
  const days = INVITE_DAYS;
  const invited = workspace
    ? t("You are invited to the {workspace} workspace on Inboxmill as {role, select, admin {admin} editor {editor} other {viewer}}.", { workspace, role })
    : t("You are invited to Inboxmill as {role, select, admin {admin} editor {editor} other {viewer}}.", { role });
  const act = hasAccount ? t("Join") : t("Make your account");
  const within = hasAccount
    ? t("Join here within {days, plural, one {# day} other {# days}}:", { days })
    : t("Make your account here within {days, plural, one {# day} other {# days}}:", { days });
  const r = await active.provider.send({
    to,
    subject: workspace ? t("You are invited to {workspace} on Inboxmill", { workspace }) : t("You are invited to Inboxmill"),
    html: `<p>${invited}</p><p><a href="${link}">${act}</a>. ${t("The link works for {days, plural, one {# day} other {# days}}.", { days })}</p>`,
    text: `${invited}\n\n${within}\n${link}`,
    headers: {},
  });
  return r.ok;
}

/** The invitation behind a link, if it can still be used. Only at the address of the workspace it is for. */
export async function findInvitation(token: string): Promise<{ id: string; email: string; role: GivableRole; hasAccount: boolean } | null> {
  if (!token || token.length > 200) return null;
  const ws = await currentWorkspace();
  const [row] = await controlDb
    .select({ id: invitations.id, email: invitations.email, role: invitations.role })
    .from(invitations)
    .where(and(eq(invitations.tokenHash, hash(token)), forWorkspace(ws), openInvitation()));
  if (!row) return null;
  const [acct] = await controlDb.select({ id: user.id }).from(user).where(eq(user.email, row.email));
  return { ...row, role: row.role as GivableRole, hasAccount: !!acct };
}

export async function revokeInvitation(by: Actor, id: string): Promise<void> {
  const ws = await currentWorkspace();
  const [row] = await controlDb.update(invitations).set({ revokedAt: sql`now()` }).where(and(eq(invitations.id, id), forWorkspace(ws), openInvitation())).returning({ email: invitations.email });
  if (row) await recordAudit({ kind: "user", id: by.id }, "invitation.revoked", row.email, `Withdrew the invitation for ${row.email}`);
}

/** Why `by` may not change `target`, or null when they may. */
function refuse(by: Actor, target: { id: string; role: Role } | undefined): string | null {
  if (!target) return m("This person no longer has an account.");
  if (target.id === by.id) return m("You cannot change your own account here.");
  if (target.role === "owner") return m("Nobody can change or remove the owner.");
  return null;
}

export async function setRole(by: Actor, memberId: string, role: string): Promise<R> {
  if (!(GIVABLE as readonly string[]).includes(role)) return { error: m("Choose admin, editor or viewer.") };
  const target = (await listMembers()).find((m) => m.id === memberId);
  const no = refuse(by, target);
  if (no) return { error: no };
  const ws = await currentWorkspace();
  // The role is checked again in the update, so a change to the owner in between is not overwritten.
  const done = ws.id
    ? await controlDb
        .update(workspaceMembers)
        .set({ role })
        .where(and(eq(workspaceMembers.workspaceId, ws.id), eq(workspaceMembers.userId, memberId), sql`${workspaceMembers.role} <> 'owner'`))
        .returning({ id: workspaceMembers.userId })
    : await controlDb.update(user).set({ role, updatedAt: new Date() }).where(and(eq(user.id, memberId), sql`${user.role} <> 'owner'`)).returning({ id: user.id });
  if (!done.length) return { error: m("Nobody can change or remove the owner.") };
  // Someone who may no longer invite should not keep links that make admins.
  if (role !== "admin") await withdrawInvitationsBy(memberId);
  await recordAudit({ kind: "user", id: by.id }, "member.role", memberId, `${target!.email} is now ${ROLE_LABEL[role as GivableRole]}`);
  return { ok: true };
}

/**
 * Takes the person out of the current workspace. When they then belong nowhere, the account goes too,
 * and their sessions end with it.
 */
export async function removeMember(by: Actor, memberId: string): Promise<R> {
  const target = (await listMembers()).find((m) => m.id === memberId);
  const no = refuse(by, target);
  if (no) return { error: no };
  await withdrawInvitationsBy(memberId);
  const ws = await currentWorkspace();
  const done = ws.id
    ? await controlDb
        .delete(workspaceMembers)
        .where(and(eq(workspaceMembers.workspaceId, ws.id), eq(workspaceMembers.userId, memberId), sql`${workspaceMembers.role} <> 'owner'`))
        .returning({ id: workspaceMembers.userId })
    : await controlDb.update(user).set({ role: NO_ROLE, updatedAt: new Date() }).where(and(eq(user.id, memberId), sql`${user.role} <> 'owner'`)).returning({ id: user.id });
  if (!done.length) return { error: m("Nobody can change or remove the owner.") };
  await controlDb.delete(user).where(
    and(
      eq(user.id, memberId),
      eq(user.role, NO_ROLE),
      sql`not exists (select 1 from ${workspaceMembers} where ${workspaceMembers.userId} = ${user.id})`,
    ),
  );
  await recordAudit({ kind: "user", id: by.id }, "member.removed", memberId, `Removed ${target!.email}`);
  return { ok: true };
}

/** Withdraws the links `memberId` made for the current workspace. */
async function withdrawInvitationsBy(memberId: string): Promise<void> {
  const ws = await currentWorkspace();
  await controlDb
    .update(invitations)
    .set({ revokedAt: sql`now()` })
    .where(and(eq(invitations.invitedBy, memberId), forWorkspace(ws), isNull(invitations.acceptedAt), isNull(invitations.revokedAt)));
}

export async function recordJoined(member: { id: string; email: string }, role: Role): Promise<void> {
  await recordAudit({ kind: "user", id: member.id }, "member.joined", member.id, `${member.email} joined as ${ROLE_LABEL[role]}`);
}

export type ActivityRow = { id: string; at: Date; who: string; action: string; summary: string };

/** The latest entries of the activity log, with a readable name for each actor. */
export async function activity(limit = 200): Promise<ActivityRow[]> {
  const t = await (await import("./i18n/server")).getT();
  const rows = await db
    .select({
      id: auditLog.id,
      at: auditLog.createdAt,
      kind: auditLog.actorKind,
      actorId: auditLog.actorId,
      action: auditLog.action,
      summary: auditLog.summary,
      key: agentKeys.name,
    })
    .from(auditLog)
    .leftJoin(agentKeys, and(eq(auditLog.actorKind, "agent"), sql`${agentKeys.id}::text = ${auditLog.actorId}`))
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    .limit(limit);
  // People are in the control database, so their names are looked up there, not joined.
  const ids = [...new Set(rows.flatMap((r) => (r.kind === "user" && r.actorId ? [r.actorId] : [])))];
  const names = new Map(ids.length ? (await controlDb.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, ids))).map((u) => [u.id, u.name]) : []);
  return rows.map((r) => ({
    id: r.id,
    at: r.at,
    action: r.action,
    summary: r.summary,
    who: r.kind === "user" ? (r.actorId && names.get(r.actorId)) || t("A removed person") : r.kind === "agent" ? (r.key ? t("Agent key \"{name}\"", { name: r.key }) : t("An agent key")) : "Inboxmill",
  }));
}
