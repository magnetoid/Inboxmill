import { index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, ts } from "./columns";
import { agentKeys, contacts, orders } from "./core";

/** What someone thinks of a product they bought. One for each person and product: writing again changes it. */
export const reviews = pgTable(
  "reviews",
  {
    id: id(),
    /** The shop's own id of the product, as in orders. The shop may stop listing it, so its name is kept too. */
    product: text("product").notNull(),
    productName: text("product_name").notNull(),
    contactId: uuid("contact_id").references(() => contacts.id, { onDelete: "set null" }),
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "set null" }),
    /** The name to show, as they wrote it. */
    author: text("author").notNull().default(""),
    /** 1 to 5 */
    rating: integer("rating").notNull(),
    title: text("title").notNull().default(""),
    text: text("text").notNull().default(""),
    /** Ids in media, with origin "review". */
    photos: jsonb("photos").$type<string[]>().notNull().default([]),
    /** pending, published or rejected */
    status: text("status").notNull().default("pending"),
    /** The shop's answer, shown under it. */
    reply: text("reply"),
    repliedAt: ts("replied_at"),
    /** An answer an agent suggests. It waits for the owner (approvals, kind review_reply). */
    suggestedReply: text("suggested_reply"),
    suggestedByKeyId: uuid("suggested_by_key_id").references(() => agentKeys.id, { onDelete: "set null" }),
    /** When it was last written. */
    writtenAt: ts("written_at").notNull().defaultNow(),
    publishedAt: ts("published_at"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("reviews_person").on(t.contactId, t.product), index("reviews_product").on(t.product, t.status, t.writtenAt), index("reviews_status").on(t.status, t.writtenAt)],
);

/** The discount code someone gets as thanks for reviewing: one for each order. */
export const reviewThanks = pgTable(
  "review_thanks",
  {
    id: id(),
    orderId: uuid("order_id").notNull().references(() => orders.id, { onDelete: "cascade" }).unique(),
    code: text("code").notNull(),
    expiresAt: ts("expires_at").notNull(),
    /** When the shop said it has it. */
    madeAt: ts("made_at"),
    createdAt: createdAt(),
  },
);
