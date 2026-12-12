import { sql } from "drizzle-orm";
import { db } from "@/db";

export type OrderNews = "order_placed" | "order_shipped" | "order_delivered" | "order_refunded" | "order_cancelled";
/**
 * Something happened to an order. Two orders are two occasions, so one does not wait for the other. A flow for placed
 * orders that does not ask for every one takes a person once, and remembers which order that was. Never throws.
 */
export async function enterOrderFlows(what: OrderNews, contactId: string, entryKey: string): Promise<void> {
  try {
    const once = what === "order_placed" ? sql`and (coalesce((f.trigger ->> 'every')::boolean, false) or not exists (select 1 from flow_runs r where r.flow_id = f.id and r.contact_id = ${contactId}::uuid))` : sql``;
    await db.transaction(async (tx) => {
      // Two orders of one person at the same moment: the second looks only after the first is in.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`flow-orders:${contactId}`}, 0))`);
      await tx.execute(sql`
        insert into flow_runs (flow_id, contact_id, entry_key)
        select f.id, ${contactId}::uuid, ${entryKey} from flows f where f.status = 'live' and f.trigger ->> 'type' = ${what} ${once}
        on conflict do nothing`);
    });
  } catch (e) {
    console.error("[flows] could not start a flow", e instanceof Error ? e.message : e);
  }
}

/**
 * Something happened to a contact. Puts them into every live flow that starts on it, unless they were in it before
 * for the same occasion (`entryKey`), or are in it right now.
 * Never throws: a flow must not break a signup, an order, a tag change or an event.
 */
export async function enterFlows(
  what: { type: "subscribed" } | { type: "tag_added"; tag: string } | { type: "event"; name: string },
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
