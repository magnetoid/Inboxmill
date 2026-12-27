import { sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { m } from "@/lib/i18n/translate";
import { settleEntries } from "./let-in";

export type OrderNews = "order_placed" | "order_shipped" | "order_delivered" | "order_refunded" | "order_cancelled";
export const ORDERED = m("Ordered.");
/** What `flow_runs.waiting_for` says once the thing has happened. */
export const HAPPENED = "!";

/**
 * May this person come into flow `f` (an SQL alias) now, by how often its rules let them? `usual` is what the start does when the
 * rules say nothing. Times the rules kept them out do not count. That nobody is in it twice at once is looked at elsewhere.
 */
export const mayEnter = (contact: SQL, usual: SQL | "once" | "always") => {
  // `contact` names a table of the query around this one, so the name in here must be one nobody uses there.
  const before = sql`select 1 from flow_runs been where been.flow_id = f.id and been.contact_id = ${contact} and been.status <> 'skipped'`;
  return sql`(case coalesce(f.rules -> 'again' ->> 'mode', ${usual})
    when 'always' then true
    when 'days' then not exists (${before} and been.entered_at > now() - make_interval(days => (f.rules -> 'again' ->> 'days')::int))
    else not exists (${before}) end)`;
};
/** The entry key for a start that has no occasion of its own. With rules, a person may come more than once, so each time gets a key. */
export const plainKey = sql`(case when f.rules = '{}'::jsonb then '' else 'n:' || gen_random_uuid() end)`;

/**
 * Something happened to an order. Two orders are two occasions, so one does not wait for the other. A flow for placed
 * orders that does not ask for every one takes a person once, and remembers which order that was. Never throws.
 */
export async function enterOrderFlows(what: OrderNews, contactId: string, entryKey: string): Promise<void> {
  try {
    const usual = what === "order_placed" ? sql`case when coalesce((f.trigger ->> 'every')::boolean, false) then 'always' else 'once' end` : "always";
    await settleEntries(contactId);
    await db.transaction(async (tx) => {
      // Two orders of one person at the same moment: the second looks only after the first is in.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`flow-orders:${contactId}`}, 0))`);
      await tx.execute(sql`
        insert into flow_runs (flow_id, contact_id, entry_key)
        select f.id, ${contactId}::uuid, ${entryKey} from flows f where f.status = 'live' and f.trigger ->> 'type' = ${what} and ${mayEnter(sql`${contactId}::uuid`, usual)}
        on conflict do nothing`);
    });
  } catch (e) {
    console.error("[flows] could not start a flow", e instanceof Error ? e.message : e);
  }
}

/**
 * Something happened to a contact. Puts them into every live flow that starts on it, as often as the flow lets them, unless they
 * were in it before for the same occasion (`entryKey`), or are in it right now.
 * `byFlow`: a flow did it, not a person. Then once a day at most, so two flows cannot keep each other going.
 * Never throws: a flow must not break a signup, an order, a tag change or an event.
 */
export async function enterFlows(
  what: { type: "subscribed" } | { type: "tag_added"; tag: string } | { type: "event"; name: string },
  contactId: string,
  entryKey = "",
  opts: { byFlow?: boolean } = {},
): Promise<void> {
  try {
    const match =
      what.type === "tag_added" ? sql`and lower(f.trigger ->> 'tag') = ${what.tag.trim().toLowerCase()}` : what.type === "event" ? sql`and lower(f.trigger ->> 'name') = ${what.name.trim().toLowerCase()}` : sql``;
    const rest = opts.byFlow ? sql`and not exists (select 1 from flow_runs d where d.flow_id = f.id and d.contact_id = ${contactId}::uuid and d.entered_at > now() - interval '1 day')` : sql``;
    await settleEntries(contactId);
    await db.execute(sql`
      insert into flow_runs (flow_id, contact_id, entry_key)
      select f.id, ${contactId}::uuid, ${entryKey ? sql`${entryKey}` : plainKey} from flows f
      where f.status = 'live' and f.trigger ->> 'type' = ${what.type} ${match} ${rest}
        and not exists (select 1 from flow_runs w where w.flow_id = f.id and w.contact_id = ${contactId}::uuid and w.status = 'waiting')
        and ${mayEnter(sql`${contactId}::uuid`, what.type === "event" ? "always" : "once")}
      on conflict do nothing`);
  } catch (e) {
    console.error("[flows] could not start a flow", e instanceof Error ? e.message : e);
  }
}

/** The name under which a flow waits for a custom event. */
export const eventKey = (name: string) => `event:${name.trim().toLowerCase()}`;

/**
 * The person did something some of their flows may wait for: "click" or an `eventKey`. Those go on in the next round. Never throws.
 * `at`: when it happened, for what is reported later. What happened before the wait began does not end it; a minute is forgiven, because two clocks differ.
 */
export async function wakeFlows(contactId: string, what: string, at: Date = new Date()): Promise<void> {
  try {
    await db.execute(sql`update flow_runs set waiting_for = ${HAPPENED}, next_at = now() where contact_id = ${contactId}::uuid and status = 'waiting' and waiting_for = ${what}
      and (waiting_since is null or waiting_since <= ${at.toISOString()}::timestamptz + interval '1 minute')`);
  } catch (e) {
    console.error("[flows] could not wake a flow", e instanceof Error ? e.message : e);
  }
}

/**
 * An order is paid for. Ends the flows that end with an order, and goes on with those that wait for one. Only for people who were
 * in the flow by then, and never by the order that brought them in. Never throws.
 * `at`: when it was paid. For an order not heard of before that is when it was placed, so old orders copied from the shop end nothing.
 * `placedAt`: an order from before the cart or the look that brought them in, or else from before they came in, is not the one waited for.
 */
export async function orderEndsWaits(contactId: string, orderId: string, at: Date, placedAt: Date): Promise<void> {
  // The same moment as visitSince() in engine.ts, for all of a person's flows in one go.
  const latest = sql`r.entered_at - make_interval(hours => (f.trigger ->> 'hours')::int)`;
  const since = sql`(case f.trigger ->> 'type'
    when 'cart_abandoned' then coalesce((select e.created_at from site_events e where e.contact_id = r.contact_id and e.id::text = split_part(r.entry_key, ':', 2)), ${latest})
    when 'browse_abandoned' then coalesce((select max(e.created_at) from site_events e where e.contact_id = r.contact_id and e.kind = 'product_view' and e.created_at <= ${latest}), ${latest})
    else r.entered_at end)`;
  const mine = sql`f.id = r.flow_id and ${placedAt.toISOString()}::timestamptz >= ${since} and r.contact_id = ${contactId}::uuid and r.status = 'waiting' and r.entered_at <= ${at.toISOString()}::timestamptz and r.entry_key not like ${`order:${orderId}:%`}`;
  try {
    await db.execute(sql`update flow_runs r set status = 'left', reason = ${ORDERED}, waiting_for = null, waiting_at = null from flows f where ${mine} and f.rules -> 'exit' ->> 'ordered' = 'true'`);
    await db.execute(sql`update flow_runs r set waiting_for = ${HAPPENED}, next_at = now() from flows f where ${mine} and r.waiting_for = 'order'`);
  } catch (e) {
    console.error("[flows] could not tell flows about an order", e instanceof Error ? e.message : e);
  }
}
