import { index, integer, jsonb, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, ts } from "./columns";

/** An address of the owner's that is told when something happens in Inboxmill. */
export const webhookEndpoints = pgTable("webhook_endpoints", {
  id: id(),
  url: text("url").notNull(),
  /** Event types this address wants, for example "contact.unsubscribed". */
  events: text("events").array().notNull(),
  /** Signs every delivery. Encrypted with APP_SECRET. */
  secret: text("secret").notNull(),
  /** "active" or "paused". */
  status: text("status").notNull().default("active"),
  lastSuccessAt: ts("last_success_at"),
  lastFailureAt: ts("last_failure_at"),
  lastError: text("last_error"),
  createdAt: createdAt(),
});

/** One event on its way to one address. Tried again with growing pauses until it is taken or given up. */
export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: id(),
    endpointId: uuid("endpoint_id").notNull().references(() => webhookEndpoints.id, { onDelete: "cascade" }),
    /** The same for every address that gets this event. */
    eventId: text("event_id").notNull(),
    event: text("event").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    /** "waiting", "sending", "delivered" or "failed". */
    status: text("status").notNull().default("waiting"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: ts("next_attempt_at").notNull().defaultNow(),
    claimedAt: ts("claimed_at"),
    responseStatus: integer("response_status"),
    error: text("error"),
    deliveredAt: ts("delivered_at"),
    createdAt: createdAt(),
  },
  (t) => [index("webhook_deliveries_due").on(t.status, t.nextAttemptAt), index("webhook_deliveries_endpoint").on(t.endpointId, t.createdAt)],
);

/** Something a contact did, sent in through the API: "Started trial", "Viewed pricing". */
export const customEvents = pgTable(
  "custom_events",
  {
    id: id(),
    /** The contact, when the address belongs to one. No foreign key: the record outlives a deleted contact. */
    contactId: uuid("contact_id"),
    email: text("email").notNull(),
    name: text("name").notNull(),
    properties: jsonb("properties").$type<Record<string, unknown>>().notNull().default({}),
    occurredAt: ts("occurred_at").notNull().defaultNow(),
    keyId: uuid("key_id"),
    createdAt: createdAt(),
  },
  (t) => [index("custom_events_contact").on(t.contactId, t.occurredAt), index("custom_events_name").on(t.name, t.occurredAt), index("custom_events_email").on(t.email)],
);

