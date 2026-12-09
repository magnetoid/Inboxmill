import { jsonb, pgTable, text } from "drizzle-orm/pg-core";
import { createdAt, id } from "./columns";

/** An email layout the owner saved to start from. */
export const templates = pgTable("templates", {
  id: id(),
  name: text("name").notNull(),
  blocks: jsonb("blocks").$type<unknown[]>().notNull(),
  styles: jsonb("styles").$type<Record<string, string>>(),
  createdAt: createdAt(),
});
