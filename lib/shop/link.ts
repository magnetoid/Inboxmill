import { sql } from "drizzle-orm";
import { db } from "@/db";

/** An order is real money when the shop says it is paid for. */
export const COUNTED = ["processing", "completed"] as const;
export const ATTRIBUTION_DAYS = 5;

/** Gives orders to the campaign the buyer clicked in during the days before ordering. The latest click wins. */
export async function attribute(orderIds: string[]): Promise<void> {
  if (!orderIds.length) return;
  await db.execute(sql`
    update orders o set campaign_id = (
      select e.campaign_id from events e join sends s on s.id = e.send_id
      where s.contact_id = o.contact_id and e.kind = 'click' and e.campaign_id is not null
        and e.created_at <= o.placed_at and e.created_at > o.placed_at - make_interval(days => ${ATTRIBUTION_DAYS})
      order by e.created_at desc limit 1)
    where o.id in (${sql.join(orderIds.map((i) => sql`${i}::uuid`), sql`, `)}) and o.campaign_id is null and o.contact_id is not null`);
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
