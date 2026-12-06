import { sql } from "drizzle-orm";
import { db } from "@/db";

/**
 * Something happened to a contact. Puts them into every live flow that starts on it, unless they were in it before.
 * Never throws: a flow must not break a signup, an order or a tag change.
 */
export async function enterFlows(what: { type: "subscribed" } | { type: "order_placed" } | { type: "tag_added"; tag: string }, contactId: string): Promise<void> {
  try {
    const tag = what.type === "tag_added" ? what.tag.trim().toLowerCase() : null;
    await db.execute(sql`
      insert into flow_runs (flow_id, contact_id)
      select f.id, ${contactId}::uuid from flows f
      where f.status = 'live' and f.trigger ->> 'type' = ${what.type} ${tag === null ? sql`` : sql`and lower(f.trigger ->> 'tag') = ${tag}`}
      on conflict do nothing`);
  } catch (e) {
    console.error("[flows] could not start a flow", e instanceof Error ? e.message : e);
  }
}
