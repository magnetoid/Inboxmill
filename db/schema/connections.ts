import { sql } from "drizzle-orm";
import { index, boolean, jsonb, pgTable, primaryKey, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, ts } from "./columns";

/** An outside service Inboxmill is connected to. Which services exist is listed in lib/connectors/registry.ts. */
export const connections = pgTable(
  "connections",
  {
    id: id(),
    /** Which service: "smtp", "woocommerce", "twilio", "zernio". */
    connector: text("connector").notNull(),
    /** What it is used for: "mail", "shop", "text", "social". One active connection for each. */
    kind: text("kind").notNull(),
    /** Settings safe to show on screen. */
    config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
    /** The password or key, encrypted. */
    secret: text("secret").notNull(),
    /** What the app keeps for itself about the connection, such as when the service last reported in. */
    state: jsonb("state").$type<Record<string, unknown>>().notNull().default({}),
    active: boolean("active").notNull().default(true),
    lastError: text("last_error"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("connections_one_active").on(t.kind).where(sql`${t.active} = true`)],
);

/**
 * Something an agent prepared that reaches real people or spends money, waiting for the owner.
 * (Campaign sends and connection changes keep their own, older queues.)
 */
export const approvals = pgTable(
  "approvals",
  {
    id: id(),
    kind: text("kind").notNull(),
    subjectId: uuid("subject_id").notNull(),
    summary: text("summary").notNull(),
    /** A fingerprint of what was asked for. An approval holds only for exactly that. */
    seenHash: text("seen_hash").notNull(),
    // The database knows this key by its id only: the tables of agents are in core.ts, which imports this file.
    requestedByKeyId: uuid("requested_by_key_id").notNull(),
    note: text("note"),
    /** pending, applying, approved, declined or withdrawn */
    status: text("status").notNull().default("pending"),
    reason: text("reason"),
    /** What went wrong the last time the owner tried to approve it. */
    error: text("error"),
    decidedBy: text("decided_by"),
    decidedAt: ts("decided_at"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("approvals_one_open").on(t.kind, t.subjectId).where(sql`${t.status} in ('pending', 'applying')`),
    index("approvals_status").on(t.status, t.createdAt),
    index("approvals_key").on(t.requestedByKeyId),
  ],
);

/** Who changed what. Agents' calls are in agent_actions. */
export const auditLog = pgTable(
  "audit_log",
  {
    id: id(),
    /** user, agent or system */
    actorKind: text("actor_kind").notNull(),
    actorId: text("actor_id"),
    /** For example "connection.saved". */
    action: text("action").notNull(),
    target: text("target"),
    summary: text("summary").notNull().default(""),
    createdAt: createdAt(),
  },
  (t) => [index("audit_log_created").on(t.createdAt)],
);

/** Webhook deliveries already handled, so one that is sent twice counts once. */
export const webhookEvents = pgTable(
  "webhook_events",
  { connector: text("connector").notNull(), externalId: text("external_id").notNull(), createdAt: createdAt() },
  (t) => [primaryKey({ columns: [t.connector, t.externalId] }), index("webhook_events_created").on(t.createdAt)],
);
