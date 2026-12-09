import { sql } from "drizzle-orm";
import { db } from "@/db";

/**
 * Something happened to a contact. Puts them into every live flow that starts on it, unless they were in it before
 * for the same occasion (`entryKey`), or are in it right now.
 * Never throws: a flow must not break a signup, an order, a tag change or an event.
 */
export async function enterFlows(
  what: { type: "subscribed" } | { type: "order_placed" } | { type: "tag_added"; tag: string } | { type: "event"; name: string },
  contactId: string,
  entryKey = "",
): Promise<void> {
  try {
    const match =
      what.type === "tag_added" ? sql`and lower(f.trigger ->> 'tag') = ${what.tag.trim().toLowerCase()}` : what.type === "event" ? sql`and lower(f.trigger ->> 'name') = ${what.name.trim().toLowerCase()}` : sql``;
    await db.execute(sql`
      insert into flow_runs (flow_id, contact_id, entry_key)
      select f.id, ${contactId}::uuid, ${entryKey} from flows f
      where f.status = 'live' and f.trigger ->> 'type' = ${what.type} ${match}
        and not exists (select 1 from flow_runs w where w.flow_id = f.id and w.contact_id = ${contactId}::uuid and w.status = 'waiting')
      on conflict do nothing`);
  } catch (e) {
    console.error("[flows] could not start a flow", e instanceof Error ? e.message : e);
  }
}
