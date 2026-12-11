import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { resolveCname as dnsCname } from "node:dns/promises";
import { and, asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { z } from "zod";
import { controlDb } from "@/db/control";
import { poolFor } from "@/db/pools";
import { user } from "@/db/schema/core";
import { workspaceMembers, workspaces } from "@/db/schema/workspaces";
import { getEnv } from "@/lib/env";
import { m } from "@/lib/i18n/translate";
import { isRole, type Role } from "@/lib/roles";
import { baseUrlOf, defaultWorkspace, toWorkspace, type Workspace, type WorkspaceRow } from "./context";

type R<T = object> = ({ ok: true } & T) | { error: string };

/** Addresses the app itself uses, so no workspace can take them as a subdomain. */
const RESERVED = new Set(["www", "api", "app", "admin", "mail", "smtp", "static", "assets", "default", "status", "help"]);

const input = z.object({
  name: z.string().trim().min(1, m("Give the workspace a name.")).max(80, m("Keep the name under 80 characters.")),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .min(3, m("The address needs at least 3 characters."))
    .max(40, m("Keep the address under 40 characters."))
    .regex(/^[a-z0-9](-?[a-z0-9])*$/, m("Use lowercase letters, digits and single dashes, starting and ending with a letter or digit."))
    .refine((s) => !RESERVED.has(s), m("This address is reserved. Choose another.")),
});

/**
 * The migrations folder. The standalone server runs from .next/standalone, two levels below the app,
 * where db/migrations is not copied; the image has it in the app folder.
 */
export function findMigrations(cwd: string): string {
  const candidates = [path.join(/* turbopackIgnore: true */ cwd, "db", "migrations"), path.join(/* turbopackIgnore: true */ cwd, "..", "..", "db", "migrations")];
  return candidates.find((c) => existsSync(path.join(/* turbopackIgnore: true */ c, "meta", "_journal.json"))) ?? candidates[0]!;
}
const migrationsFolder = () => findMigrations(process.cwd());
/**
 * A workspace's database name, made from its control database's name as well as its slug, so two installs
 * on one Postgres server (development and tests, say) never share a workspace database. At most 63 characters.
 */
export function databaseName(slug: string, controlUrl: string = getEnv().DATABASE_URL): string {
  const control = decodeURIComponent(new URL(controlUrl).pathname.slice(1)) || "postgres";
  const tag = createHash("sha256").update(control).digest("hex").slice(0, 6);
  const readable = control.toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 12);
  return `${readable}_${tag}_ws_${slug.replace(/-/g, "_")}`;
}

/** Brings one workspace's database up to date. */
export async function migrateWorkspace(database: string): Promise<void> {
  await migrate(drizzle({ client: poolFor(database) }), { migrationsFolder: migrationsFolder() });
}

/**
 * Makes a workspace: its row, its database, its tables, and `by` as its owner.
 * When a step fails the row stays, marked failed with the reason, so nothing is left half made without a trace.
 */
export async function createWorkspace(by: { id: string }, raw: { name: string; slug: string }): Promise<R<{ workspace: Workspace }>> {
  const parsed = input.safeParse(raw);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? m("Check the fields.") };
  const { name, slug } = parsed.data;
  const database = databaseName(slug);

  const [row] = await controlDb.insert(workspaces).values({ name, slug, database, createdBy: by.id }).onConflictDoNothing().returning();
  if (!row) return { error: m("Another workspace already has this address.") };
  try {
    const exists = await controlDb.execute(sql`select 1 from pg_database where datname = ${database}`);
    // Never take over a database that is already there: it may hold someone else's data.
    if (exists.rows.length) throw new Error(`a database named ${database} already exists on this Postgres server`);
    // The name is made of letters, digits and underscores only, so quoting it is enough.
    await controlDb.execute(sql.raw(`create database "${database}"`));
    await migrateWorkspace(database);
    await controlDb.insert(workspaceMembers).values({ workspaceId: row.id, userId: by.id, role: "owner" }).onConflictDoNothing();
    const [ready] = await controlDb.update(workspaces).set({ status: "ready", error: null }).where(eq(workspaces.id, row.id)).returning();
    return { ok: true, workspace: toWorkspace(ready!) };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await controlDb.update(workspaces).set({ status: "failed", error: message.slice(0, 500) }).where(eq(workspaces.id, row.id));
    // Imported here: the worker loads this module, and the translations need a request.
    const { getT } = await import("@/lib/i18n/server");
    const t = await getT();
    return { error: t("The workspace could not be made: {message}", { message }) };
  }
}

/**
 * Takes away a workspace whose making failed, or stopped halfway (the app restarted) more than ten minutes ago,
 * so its address can be used again. Its database, if one was made, stays.
 */
export async function removeFailedWorkspace(id: string): Promise<R> {
  const done = await controlDb
    .delete(workspaces)
    .where(and(eq(workspaces.id, id), sql`(${workspaces.status} = 'failed' or (${workspaces.status} = 'creating' and ${workspaces.createdAt} < now() - interval '10 minutes'))`))
    .returning({ id: workspaces.id });
  return done.length ? { ok: true } : { error: m("Only a workspace that failed to be made can be removed.") };
}

export async function listWorkspaces(): Promise<WorkspaceRow[]> {
  return controlDb.select().from(workspaces).orderBy(asc(workspaces.createdAt));
}

export async function readyWorkspaces(): Promise<Workspace[]> {
  return (await controlDb.select().from(workspaces).where(eq(workspaces.status, "ready")).orderBy(asc(workspaces.createdAt))).map(toWorkspace);
}

export type Membership = { workspace: Workspace; role: Role };

/** Every workspace `userId` belongs to, the default one first when they belong to it. */
export async function workspacesFor(userId: string): Promise<Membership[]> {
  const [me] = await controlDb.select({ role: user.role }).from(user).where(eq(user.id, userId));
  const rows = await controlDb
    .select({ ws: workspaces, role: workspaceMembers.role })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(and(eq(workspaceMembers.userId, userId), eq(workspaces.status, "ready")))
    .orderBy(asc(workspaces.name));
  const out: Membership[] = [];
  if (me && isRole(me.role)) out.push({ workspace: defaultWorkspace(), role: me.role });
  for (const r of rows) if (isRole(r.role)) out.push({ workspace: toWorkspace(r.ws), role: r.role });
  return out;
}

/** The role `userId` has in `ws`, or null when they do not belong to it. */
export async function roleIn(ws: Workspace, userId: string): Promise<Role | null> {
  if (!ws.id) {
    const [row] = await controlDb.select({ role: user.role }).from(user).where(eq(user.id, userId));
    return row && isRole(row.role) ? row.role : null;
  }
  const [row] = await controlDb
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, ws.id), eq(workspaceMembers.userId, userId)));
  return row && isRole(row.role) ? row.role : null;
}

// ---- Custom domains ----

const domainInput = z
  .string()
  .trim()
  .toLowerCase()
  .max(253, m("That domain is too long."))
  .regex(/^(?!-)([a-z0-9-]{1,63}(?<!-)\.)+[a-z]{2,63}$/, m("Enter a domain such as mail.yourshop.com, without https://."));

/**
 * Where a workspace's own domain must point: its subdomain. That proves which workspace the domain is for,
 * not only that it reaches this install.
 */
export const cnameTarget = (ws: { slug: string | null }) => `${ws.slug}.${new URL(getEnv().APP_URL).hostname}`;

/** The workspace as it is now, for long-running work (the worker) that would otherwise keep an old address. */
export async function freshWorkspace(ws: Workspace): Promise<Workspace> {
  if (!ws.id) return defaultWorkspace();
  const [row] = await controlDb.select().from(workspaces).where(eq(workspaces.id, ws.id));
  return row ? toWorkspace(row) : ws;
}

/** Sets (or clears, with "") the workspace's own domain. Links keep using the subdomain until the domain checks out. */
export async function setCustomDomain(workspaceId: string, raw: string): Promise<R> {
  if (!raw.trim()) {
    const [row] = await controlDb.select().from(workspaces).where(eq(workspaces.id, workspaceId));
    if (row) await controlDb.update(workspaces).set({ customDomain: null, domainStatus: "none", domainCheckedAt: null, formerDomains: retire(row) }).where(eq(workspaces.id, workspaceId));
    return { ok: true };
  }
  const parsed = domainInput.safeParse(raw);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? m("Enter a domain.") };
  const domain = parsed.data;
  const app = new URL(getEnv().APP_URL).hostname;
  if (domain === app || domain.endsWith(`.${app}`)) return { error: m("Use a domain of your own, not one under this app's address.") };
  const [row] = await controlDb.select().from(workspaces).where(eq(workspaces.id, workspaceId));
  if (!row) return { error: m("This workspace no longer exists.") };
  if (row.customDomain === domain) return { ok: true };
  const done = await controlDb
    .update(workspaces)
    .set({ customDomain: domain, domainStatus: "checking", domainCheckedAt: null, formerDomains: retire(row) })
    .where(eq(workspaces.id, workspaceId))
    .returning({ id: workspaces.id })
    .catch((e: { code?: string; cause?: { code?: string } }) => {
      if (e.code === "23505" || e.cause?.code === "23505") return "taken" as const;
      throw e;
    });
  if (done === "taken") return { error: m("Another workspace already uses this domain.") };
  return done.length ? { ok: true } : { error: m("This workspace no longer exists.") };
}

/** A domain that was in use goes on the list of former ones, so links already sent through it keep opening. */
const retire = (row: WorkspaceRow): string[] =>
  row.customDomain && row.domainStatus === "active" && !row.formerDomains.includes(row.customDomain) ? [...row.formerDomains, row.customDomain] : row.formerDomains;

export type Resolver = (host: string) => Promise<string[]>;

/**
 * Looks the domain up. It becomes active when its CNAME points at this app's host.
 * A domain that stops pointing here is not switched off: links already sent through it would break.
 */
export async function checkCustomDomain(workspaceId: string, resolve: Resolver = dnsCname): Promise<{ active: boolean; found: string[] }> {
  const [row] = await controlDb.select().from(workspaces).where(eq(workspaces.id, workspaceId));
  if (!row?.customDomain) return { active: false, found: [] };
  const domain = row.customDomain;
  const found = await resolve(domain).catch(() => [] as string[]);
  const target = cnameTarget(row);
  const points = found.some((f) => f.replace(/\.$/, "").toLowerCase() === target);
  const active = points || row.domainStatus === "active";
  // Only for the domain that was looked up: if it was changed meanwhile, this answer is about another one.
  const done = await controlDb
    .update(workspaces)
    .set({ domainStatus: active ? "active" : "checking", domainCheckedAt: new Date() })
    .where(and(eq(workspaces.id, workspaceId), eq(workspaces.customDomain, domain)))
    .returning({ id: workspaces.id });
  return { active: active && done.length > 0, found };
}

/** Checks every workspace domain still waiting for its DNS record. Run from the main workspace's round. */
export async function checkPendingDomains(resolve: Resolver = dnsCname): Promise<void> {
  const rows = await controlDb.select({ id: workspaces.id }).from(workspaces).where(and(eq(workspaces.domainStatus, "checking"), eq(workspaces.status, "ready")));
  for (const r of rows) await checkCustomDomain(r.id, resolve).catch((e) => console.error("[workspaces] domain check failed", e instanceof Error ? e.message : e));
}

export { baseUrlOf };
