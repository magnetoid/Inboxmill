import { sql } from "drizzle-orm";
import { index, pgTable, primaryKey, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, ts } from "./columns";
import { user } from "./core";

/**
 * A workspace besides the default one. Its data is in a Postgres database of its own (`database`).
 * These two tables are only read in the control database, the one in DATABASE_URL; the default workspace has no row.
 */
export const workspaces = pgTable(
  "workspaces",
  {
    id: id(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    database: text("database").notNull(),
    /** creating, ready or failed */
    status: text("status").notNull().default("creating"),
    error: text("error"),
    /** A domain of the workspace's own, such as mail.teashop.com. */
    customDomain: text("custom_domain"),
    /** none, checking or active. Links use the domain only when it is active. */
    domainStatus: text("domain_status").notNull().default("none"),
    domainCheckedAt: ts("domain_checked_at"),
    /** Domains it used before. They keep reaching it, so links already sent through them still open. */
    formerDomains: text("former_domains").array().notNull().default(sql`'{}'::text[]`),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("workspaces_slug").on(t.slug), uniqueIndex("workspaces_database").on(t.database), uniqueIndex("workspaces_custom_domain").on(t.customDomain)],
);

/** Who belongs to a workspace other than the default one, and their role there. In the default workspace, `user.role` is the role. */
export const workspaceMembers = pgTable(
  "workspace_members",
  {
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.userId] }),
    index("workspace_members_user").on(t.userId),
    // One owner per workspace.
    uniqueIndex("workspace_members_one_owner").on(t.workspaceId).where(sql`${t.role} = 'owner'`),
  ],
);
