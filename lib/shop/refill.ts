// How long a product lasts, learnt from people who bought it again, and reminders before theirs runs out.
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { mayEnter } from "@/lib/flows/enter";
import { COUNTED } from "./link";

const LOOK_BACK_DAYS = 730;
/** Fewer than this says nothing about a product. */
const MIN_GAPS = 5;
const MIN_PEOPLE = 3;
/** Something bought again the next day was forgotten the first time; after a year it is no habit. */
const SHORTEST = 5;
const LONGEST = 365;
/** A flow turned on today does not write about what ran out long ago. */
const LATE_DAYS = 7;
const REST_DAYS = 3;
const counted = sql.join(COUNTED.map((s) => sql`${s}`), sql`, `);

/** Each product's orders by person: how many pieces, and when. An order with the same product in two lines is one purchase. */
const purchases = sql`
  select coalesce(o.contact_id::text, o.email) as who, o.contact_id, o.id as order_id, i ->> 'productId' as product, o.placed_at, greatest(1, sum((i ->> 'quantity')::int)) as pieces
  from orders o, jsonb_array_elements(o.items) i
  where o.status in (${counted}) and o.placed_at > now() - make_interval(days => ${LOOK_BACK_DAYS}) and coalesce(i ->> 'productId', '') <> '' and coalesce(o.contact_id::text, o.email) is not null
  group by 1, 2, 3, 4, 5`;

/** Each night: the middle of the days one piece lasted. Returns how many products it knows. */
export async function computeProductGaps(): Promise<number> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`delete from product_gaps`);
    const r = await tx.execute(sql`
      with bought as (${purchases}),
      gaps as (
        select product, who, extract(epoch from lead(placed_at) over w - placed_at) / 86400.0 as days, pieces from bought window w as (partition by who, product order by placed_at))
      insert into product_gaps (product, days, people)
      select product, percentile_cont(0.5) within group (order by days / pieces), count(distinct who)
      from gaps where days between ${SHORTEST} and ${LONGEST}
      group by product having count(*) >= ${MIN_GAPS} and count(distinct who) >= ${MIN_PEOPLE}`);
    return r.rowCount ?? 0;
  });
}

/** The products reminders work for, most people first. */
export async function listGaps(limit = 100): Promise<{ product: string; days: number; people: number }[]> {
  const { rows } = await db.execute<{ name: string; days: number; people: number }>(sql`select p.name, g.days, g.people from product_gaps g join products p on p.external_id = g.product order by g.people desc, p.name limit ${limit}`);
  return rows.map((r) => ({ product: r.name, days: Math.round(Number(r.days)), people: r.people }));
}

/** Each night: people whose last purchase of a product runs out soon enter the flows that ask for it. Returns how many. */
export async function enterRefills(): Promise<number> {
  if (!(await db.execute(sql`select 1 from flows where status = 'live' and trigger ->> 'type' = 'replenish' limit 1`)).rows.length) return 0;
  const r = await db.execute(sql`
    with bought as (${purchases}),
    latest as (select distinct on (contact_id, product) * from bought where contact_id is not null order by contact_id, product, placed_at desc),
    ends as (
      select l.contact_id, l.order_id, p.id as product_id, l.placed_at + least(${LONGEST}, g.days * l.pieces) * interval '1 day' as at
      from latest l join product_gaps g on g.product = l.product
      join products p on p.external_id = l.product and p.status = 'publish' and p.url is not null and p.in_stock is distinct from false)
    insert into flow_runs (flow_id, contact_id, entry_key)
    select distinct on (f.id, e.contact_id) f.id, e.contact_id, 'refill:' || e.product_id || ':' || e.order_id
    from flows f
    join ends e on now() >= e.at - make_interval(days => (f.trigger ->> 'daysBefore')::int) and now() < e.at - make_interval(days => (f.trigger ->> 'daysBefore')::int) + make_interval(days => ${LATE_DAYS})
    join contacts c on c.id = e.contact_id and c.status = 'subscribed'
    where f.status = 'live' and f.trigger ->> 'type' = 'replenish' and ${mayEnter(sql`e.contact_id`, "always")}
      and not exists (select 1 from flow_runs w where w.flow_id = f.id and w.contact_id = e.contact_id and (w.status = 'waiting' or w.entered_at > now() - make_interval(days => ${REST_DAYS}) or w.entry_key = 'refill:' || e.product_id || ':' || e.order_id))
    order by f.id, e.contact_id, e.at
    on conflict do nothing`);
  return r.rowCount ?? 0;
}
