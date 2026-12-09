import { index, integer, boolean, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, ts } from "./columns";

/** A page or profile Inboxmill can post to, as the social service (Zernio) lists it. */
export const socialAccounts = pgTable("social_accounts", {
  id: id(),
  /** The service's own id for it. */
  externalId: text("external_id").notNull().unique(),
  platform: text("platform").notNull(),
  name: text("name").notNull(),
  handle: text("handle").notNull().default(""),
  picture: text("picture"),
  url: text("url"),
  /** connected, reconnect (the network wants a new login) or gone (the service no longer lists it) */
  status: text("status").notNull().default("connected"),
  /** The owner took it off Inboxmill's list. It stays connected at the service. */
  hidden: boolean("hidden").notNull().default(false),
  createdAt: createdAt(),
});

export type SocialOptions = { title?: string; firstComment?: string; story?: boolean };

export const socialPosts = pgTable(
  "social_posts",
  {
    id: id(),
    text: text("text").notNull().default(""),
    link: text("link").notNull().default(""),
    mediaIds: jsonb("media_ids").$type<string[]>().notNull().default([]),
    options: jsonb("options").$type<SocialOptions>().notNull().default({}),
    /** draft, awaiting_approval, scheduled, publishing, published, partial or failed */
    status: text("status").notNull().default("draft"),
    /** When it goes out. On a draft or a request: when it should. Empty means at once. */
    scheduledAt: ts("scheduled_at"),
    createdByKeyId: uuid("created_by_key_id"),
    /** Why the owner said no the last time. The agent reads it. */
    declineReason: text("decline_reason"),
    createdAt: createdAt(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [index("social_posts_status").on(t.status, t.scheduledAt)],
);

/** One post on one channel. */
export const socialPostTargets = pgTable(
  "social_post_targets",
  {
    id: id(),
    postId: uuid("post_id").notNull().references(() => socialPosts.id, { onDelete: "cascade" }),
    accountId: uuid("account_id").notNull().references(() => socialAccounts.id),
    /** Replaces the post's text on this channel. */
    textOverride: text("text_override"),
    /** waiting, handing (being given to the service), publishing (the service has it), published, failed or unconfirmed */
    status: text("status").notNull().default("waiting"),
    /** The service posts once per key, so a repeat after a lost answer is safe for a day. */
    /** A try ended without a clear answer, so it may be out already. */
    unsure: boolean("unsure").notNull().default(false),
    /** The request as first made. A repeat under the same key must be the same, word for word. */
    request: text("request"),
    idempotencyKey: uuid("idempotency_key").notNull().defaultRandom(),
    /** When the key was first used. */
    firstTriedAt: ts("first_tried_at"),
    handedAt: ts("handed_at"),
    nextAttemptAt: ts("next_attempt_at"),
    attempts: integer("attempts").notNull().default(0),
    remoteId: text("remote_id"),
    url: text("url"),
    error: text("error"),
    publishedAt: ts("published_at"),
  },
  (t) => [uniqueIndex("social_targets_once").on(t.postId, t.accountId), index("social_targets_status").on(t.status)],
);
