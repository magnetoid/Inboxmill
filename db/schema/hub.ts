import { sql } from "drizzle-orm";
import { check, index, integer, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, ts } from "./columns";
import { contacts, products, visitors } from "./core";

/**
 * A code asked for on the customer page, whoever the address belongs to: the worker sends it only to a customer, so nobody
 * outside can tell. `code` is a keyed hash, null when nothing was sent.
 */
export const hubCodes = pgTable(
  "hub_codes",
  {
    id: id(),
    email: text("email").notNull(),
    code: text("code"),
    /** When the worker dealt with it. */
    sentAt: ts("sent_at"),
    tries: integer("tries").notNull().default(0),
    usedAt: ts("used_at"),
    createdAt: createdAt(),
  },
  (t) => [index("hub_codes_email").on(t.email, t.createdAt), index("hub_codes_open").on(t.createdAt).where(sql`${t.sentAt} is null`)],
);

/** A product someone put on their wish list: a contact's, or a browser's while nobody knows whose it is. */
export const wishlistItems = pgTable(
  "wishlist_items",
  {
    id: id(),
    productId: uuid("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id").references(() => contacts.id, { onDelete: "cascade" }),
    visitorId: uuid("visitor_id").references(() => visitors.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("wishlist_contact").on(t.contactId, t.productId),
    uniqueIndex("wishlist_visitor").on(t.visitorId, t.productId),
    index("wishlist_product").on(t.productId),
    check("wishlist_owner", sql`num_nonnulls(${t.contactId}, ${t.visitorId}) = 1`),
  ],
);
