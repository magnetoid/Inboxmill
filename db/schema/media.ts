import { index, integer, bigint, pgTable, text } from "drizzle-orm/pg-core";
import { createdAt, id } from "./columns";

/** A picture, video or PDF the owner uploaded. The file itself is in MEDIA_DIR under `storageKey`. */
export const media = pgTable(
  "media",
  {
    id: id(),
    /** image, video or document */
    kind: text("kind").notNull(),
    filename: text("filename").notNull(),
    mime: text("mime").notNull(),
    size: bigint("size", { mode: "number" }).notNull(),
    width: integer("width"),
    height: integer("height"),
    storageKey: text("storage_key").notNull().unique(),
    alt: text("alt").notNull().default(""),
    /** owner: uploaded to the library. review: a customer's picture, which the library does not show. */
    origin: text("origin").notNull().default("owner"),
    createdAt: createdAt(),
  },
  (t) => [index("media_created").on(t.createdAt)],
);
