import { date, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, ts } from "./columns";
import { socialAccounts, socialPostTargets } from "./social";

/** The numbers a network reports for one post on one channel, as last read. */
export const socialMetrics = pgTable("social_metrics", {
  targetId: uuid("target_id").primaryKey().references(() => socialPostTargets.id, { onDelete: "cascade" }),
  values: jsonb("values").$type<Record<string, number>>().notNull(),
  readAt: ts("read_at").notNull(),
});

export const socialFollowers = pgTable(
  "social_followers",
  { accountId: uuid("account_id").notNull().references(() => socialAccounts.id, { onDelete: "cascade" }), day: date("day").notNull(), followers: integer("followers").notNull() },
  (t) => [primaryKey({ columns: [t.accountId, t.day] })],
);

/** What people said on the networks: a comment, a conversation, a review or a mention. */
export const socialInbox = pgTable(
  "social_inbox",
  {
    id: id(),
    /** comment, message, review or mention */
    kind: text("kind").notNull(),
    externalId: text("external_id").notNull(),
    accountId: uuid("account_id").notNull().references(() => socialAccounts.id, { onDelete: "cascade" }),
    author: text("author").notNull().default(""),
    text: text("text").notNull().default(""),
    /** The post it is about, in short. */
    about: text("about").notNull().default(""),
    url: text("url"),
    /** 1 to 5, on a review. */
    rating: integer("rating"),
    /** open or done */
    status: text("status").notNull().default("open"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("social_inbox_once").on(t.kind, t.externalId), index("social_inbox_status").on(t.status, t.receivedAt)],
);

export const socialReplies = pgTable(
  "social_replies",
  {
    id: id(),
    itemId: uuid("item_id").notNull().references(() => socialInbox.id, { onDelete: "cascade" }),
    text: text("text").notNull(),
    /** awaiting_approval, sending, sent, failed, unconfirmed or declined */
    status: text("status").notNull(),
    idempotencyKey: uuid("idempotency_key").notNull().defaultRandom(),
    createdByKeyId: uuid("created_by_key_id"),
    error: text("error"),
    sentAt: ts("sent_at"),
    createdAt: createdAt(),
  },
  (t) => [index("social_replies_item").on(t.itemId)],
);

/** Money spent to show a post to more people, on Facebook or Instagram. */
export const socialBoosts = pgTable(
  "social_boosts",
  {
    id: id(),
    targetId: uuid("target_id").notNull().references(() => socialPostTargets.id),
    /** The ad account that pays, as Zernio names it. */
    adAccountId: text("ad_account_id").notNull(),
    adAccountName: text("ad_account_name").notNull(),
    currency: text("currency").notNull(),
    /** The most that can be spent in all, in cents. */
    budgetCents: integer("budget_cents").notNull(),
    days: integer("days").notNull(),
    goal: text("goal").notNull(),
    linkUrl: text("link_url").notNull(),
    countries: jsonb("countries").$type<string[]>().notNull(),
    ageMin: integer("age_min").notNull(),
    ageMax: integer("age_max").notNull(),
    /** Who the ad is for and who pays. Europe's law wants it shown. */
    payer: text("payer").notNull(),
    /** checked (Meta accepts it, nothing spent), awaiting_approval, starting, running, stopped, ended, failed, unconfirmed or declined */
    status: text("status").notNull().default("checked"),
    idempotencyKey: uuid("idempotency_key").notNull().defaultRandom(),
    jobId: text("job_id"),
    adId: text("ad_id"),
    spentCents: integer("spent_cents"),
    results: jsonb("results").$type<Record<string, number>>(),
    createdByKeyId: uuid("created_by_key_id"),
    error: text("error"),
    startedAt: ts("started_at"),
    endsAt: ts("ends_at"),
    createdAt: createdAt(),
  },
  (t) => [index("social_boosts_status").on(t.status), index("social_boosts_target").on(t.targetId)],
);
