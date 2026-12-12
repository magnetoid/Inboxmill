import { sql } from "drizzle-orm";
import { db } from "@/db";
import { tracking } from "@/lib/tracking";

/** An order is real money when the shop says it is paid for. */
export const COUNTED = ["processing", "completed"] as const;

/**
 * Gives orders to the email the buyer clicked in during the days before ordering. The latest click wins. When the owner
 * lets opens count, the latest open stands in for a missing click; opens by a machine ("auto_open") never do.
 * An order that is credited stays so, whatever the owner changes later.
 */
export async function attribute(orderIds: string[]): Promise<void> {
  if (!orderIds.length) return;
  const { clickDays, openDays } = await tracking();
  await db.execute(sql`
    update orders o set campaign_id = hit.campaign_id, send_id = hit.send_id, credited_by = hit.kind
    from orders x cross join lateral (
      select e.campaign_id, e.send_id, e.kind::text as kind from events e join sends s on s.id = e.send_id
      where s.contact_id = x.contact_id and e.campaign_id is not null and e.created_at <= x.placed_at
        and ((e.kind = 'click' and e.created_at > x.placed_at - make_interval(days => ${clickDays}))
          or (e.kind = 'open' and ${openDays} > 0 and e.created_at > x.placed_at - make_interval(days => ${openDays})))
      order by (e.kind = 'click') desc, e.created_at desc limit 1) hit
    where o.id = x.id and x.id in (${sql.join(orderIds.map((i) => sql`${i}::uuid`), sql`, `)}) and x.campaign_id is null and x.contact_id is not null`);
}

/** Joins orders that belong to nobody yet to the contact with the same address. Returns how many were joined. */
export async function linkOrders(email?: string): Promise<number> {
  const r = await db.execute<{ id: string }>(sql`
    update orders o set contact_id = c.id from contacts c
    where o.contact_id is null and o.email = c.email ${email ? sql`and c.email = ${email}` : sql``}
    returning o.id`);
  await attribute(r.rows.map((x) => x.id));
  return r.rows.length;
}
