import { jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { createdAt, id } from "./columns";

/** An email layout the owner saved to start from. */
export const templates = pgTable("templates", {
  id: id(),
  name: text("name").notNull(),
  blocks: jsonb("blocks").$type<unknown[]>().notNull(),
  styles: jsonb("styles").$type<Record<string, string>>(),
  createdAt: createdAt(),
});

/** A block the owner uses in many emails. Emails hold a copy that knows where it came from (lib/email/saved-blocks.ts). */
export const savedBlocks = pgTable("saved_blocks", {
  id: id(),
  name: text("name").notNull(),
  block: jsonb("block").$type<unknown>().notNull(),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
