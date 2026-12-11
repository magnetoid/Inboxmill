import { jsonb, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { createdAt, id, ts } from "./columns";
import type { DomainReport } from "@/lib/domains/check";

/** A domain the owner sends from, and what its DNS said when last checked. */
export const sendingDomains = pgTable(
  "sending_domains",
  {
    id: id(),
    name: text("name").notNull(),
    /** Where the DKIM key lives (the part before ._domainkey). Null: look under the common names. */
    dkimSelector: text("dkim_selector"),
    /** "pass", "warn", "fail", "unknown" (DNS did not answer), or "unchecked". */
    status: text("status").notNull().default("unchecked"),
    report: jsonb("report").$type<DomainReport>(),
    checkedAt: ts("checked_at"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("sending_domains_name").on(t.name)],
);
