import { boolean, index, integer, jsonb, pgTable, primaryKey, text, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, ts } from "./columns";
import { savedFilters } from "./core";

/** A saved filter kept in step with a list in an ad account. */
export const adAudiences = pgTable(
  "ad_audiences",
  {
    id: id(),
    /** meta or google */
    platform: text("platform").notNull(),
    name: text("name").notNull(),
    /** The saved filter it was made from. The filter itself is copied below when approved. */
    savedFilterId: uuid("saved_filter_id").references(() => savedFilters.id, { onDelete: "set null" }),
    filter: jsonb("filter").$type<unknown>().notNull(),
    /** The ad account it goes to, as connected when it was made. */
    account: text("account").notNull(),
    /** awaiting_approval, active, paused or declined */
    status: text("status").notNull().default("active"),
    remoteId: text("remote_id"),
    /** What the network last said about the list: size, match rate, state. */
    remote: jsonb("remote").$type<Record<string, unknown>>(),
    syncedAt: ts("synced_at"),
    /** How many were in it, added and removed at the last sync. */
    members: integer("members").notNull().default(0),
    added: integer("added").notNull().default(0),
    removed: integer("removed").notNull().default(0),
    lastError: text("last_error"),
    /** Google only: when the owner confirmed these people agreed to ads and accepted the Customer Match terms. Nothing is sent before. */
    confirmedAt: ts("confirmed_at"),
    createdByKeyId: uuid("created_by_key_id"),
    createdAt: createdAt(),
  },
  (t) => [index("ad_audiences_status").on(t.status)],
);

/** The hashed emails Inboxmill has put in an audience, so the next sync sends only the difference. */
export const adAudienceMembers = pgTable(
  "ad_audience_members",
  {
    audienceId: uuid("audience_id").notNull().references(() => adAudiences.id, { onDelete: "cascade" }),
    hash: text("hash").notNull(),
    /** Google takes a batch first and works on it later: the request to ask about, until it says it is done. */
    requestId: text("request_id"),
    /** Being taken out: kept until the network says it is out, so a removal that failed is sent again. */
    removing: boolean("removing").notNull().default(false),
    /** When it was last sent. Google forgets members after a while, so they are sent again before then. */
    sentAt: ts("sent_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.audienceId, t.hash] }), index("ad_audience_members_request").on(t.audienceId, t.requestId)],
);
