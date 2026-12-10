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
import { isRole, type Role } from "@/lib/roles";
import { baseUrlOf, defaultWorkspace, toWorkspace, type Workspace, type WorkspaceRow } from "./context";

type R<T = object> = ({ ok: true } & T) | { error: string };

/** Addresses the app itself uses, so no workspace can take them as a subdomain. */
const RESERVED = new Set(["www", "api", "app", "admin", "mail", "smtp", "static", "assets", "default", "status", "help"]);

const input = z.object({
  name: z.string().trim().min(1, "Give the workspace a name.").max(80, "Keep the name under 80 characters."),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .min(3, "The address needs at least 3 characters.")
    .max(40, "Keep the address under 40 characters.")
    .regex(/^[a-z0-9](-?[a-z0-9])*$/, "Use lowercase letters, digits and single dashes, starting and ending with a letter or digit.")
    .refine((s) => !RESERVED.has(s), "This address is reserved. Choose another."),
});

const migrationsFolder = () => path.join(/* turbopackIgnore: true */ process.cwd(), "db", "migrations");
export const databaseName = (slug: string) => `inboxmill_ws_${slug.replace(/-/g, "_")}`;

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
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the fields." };
  const { name, slug } = parsed.data;
  const database = databaseName(slug);

  const [row] = await controlDb.insert(workspaces).values({ name, slug, database, createdBy: by.id }).onConflictDoNothing().returning();
  if (!row) return { error: "Another workspace already has this address." };
  try {
    const exists = await controlDb.execute(sql`select 1 from pg_database where datname = ${database}`);
    // The name is checked above to letters, digits and underscores, so quoting it is enough.
    if (!exists.rows.length) await controlDb.execute(sql.raw(`create database "${database}"`));
    await migrateWorkspace(database);
    await controlDb.insert(workspaceMembers).values({ workspaceId: row.id, userId: by.id, role: "owner" }).onConflictDoNothing();
    const [ready] = await controlDb.update(workspaces).set({ status: "ready", error: null }).where(eq(workspaces.id, row.id)).returning();
    return { ok: true, workspace: toWorkspace(ready!) };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await controlDb.update(workspaces).set({ status: "failed", error: message.slice(0, 500) }).where(eq(workspaces.id, row.id));
    return { error: `The workspace could not be made: ${message}` };
  }
}

/** Takes away a workspace whose making failed, so its address can be used again. Its database, if one was made, stays. */
export async function removeFailedWorkspace(id: string): Promise<R> {
  const done = await controlDb.delete(workspaces).where(and(eq(workspaces.id, id), eq(workspaces.status, "failed"))).returning({ id: workspaces.id });
  return done.length ? { ok: true } : { error: "Only a workspace that failed to be made can be removed." };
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
  .max(253, "That domain is too long.")
  .regex(/^(?!-)([a-z0-9-]{1,63}(?<!-)\.)+[a-z]{2,63}$/, "Enter a domain such as mail.yourshop.com, without https://.");

/** Where a custom domain must point: the host of APP_URL. */
export const cnameTarget = () => new URL(getEnv().APP_URL).hostname;

/** Sets (or clears, with "") the workspace's own domain. Links keep using the subdomain until the domain checks out. */
export async function setCustomDomain(workspaceId: string, raw: string): Promise<R> {
  if (!raw.trim()) {
    await controlDb.update(workspaces).set({ customDomain: null, domainStatus: "none", domainCheckedAt: null }).where(eq(workspaces.id, workspaceId));
    return { ok: true };
  }
  const parsed = domainInput.safeParse(raw);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Enter a domain." };
  const domain = parsed.data;
  const app = cnameTarget();
  if (domain === app || domain.endsWith(`.${app}`)) return { error: "Use a domain of your own, not one under this app's address." };
  const done = await controlDb
    .update(workspaces)
    .set({ customDomain: domain, domainStatus: "checking", domainCheckedAt: null })
    .where(eq(workspaces.id, workspaceId))
    .returning({ id: workspaces.id })
    .catch((e: { code?: string; cause?: { code?: string } }) => {
      if (e.code === "23505" || e.cause?.code === "23505") return "taken" as const;
      throw e;
    });
  if (done === "taken") return { error: "Another workspace already uses this domain." };
  return done.length ? { ok: true } : { error: "This workspace no longer exists." };
}

export type Resolver = (host: string) => Promise<string[]>;

/**
 * Looks the domain up. It becomes active when its CNAME points at this app's host.
 * A domain that stops pointing here is not switched off: links already sent through it would break.
 */
export async function checkCustomDomain(workspaceId: string, resolve: Resolver = dnsCname): Promise<{ active: boolean; found: string[] }> {
  const [row] = await controlDb.select().from(workspaces).where(eq(workspaces.id, workspaceId));
  if (!row?.customDomain) return { active: false, found: [] };
  const found = await resolve(row.customDomain).catch(() => [] as string[]);
  const target = cnameTarget();
  const points = found.some((f) => f.replace(/\.$/, "").toLowerCase() === target);
  const active = points || row.domainStatus === "active";
  await controlDb.update(workspaces).set({ domainStatus: active ? "active" : "checking", domainCheckedAt: new Date() }).where(eq(workspaces.id, workspaceId));
  return { active, found };
}

/** Checks every workspace domain still waiting for its DNS record. Run from the main workspace's round. */
export async function checkPendingDomains(resolve: Resolver = dnsCname): Promise<void> {
  const rows = await controlDb.select({ id: workspaces.id }).from(workspaces).where(and(eq(workspaces.domainStatus, "checking"), eq(workspaces.status, "ready")));
  for (const r of rows) await checkCustomDomain(r.id, resolve).catch((e) => console.error("[workspaces] domain check failed", e instanceof Error ? e.message : e));
}

export { baseUrlOf };
