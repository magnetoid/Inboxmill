// Where sales come from, what sells, and what a customer is worth. See docs/superpowers/specs/2026-12-14-reports-board-design.md.
// Money is paid orders in the shop's currency. Days are UTC, whole, with today, as on Home. A person is an email address.
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { dayStart, paidIn } from "@/lib/home";
import { COUNTED } from "@/lib/shop/link";

export type Part = { orders: number; revenueCents: number };
const part = (orders: unknown, cents: unknown): Part => ({ orders: Number(orders ?? 0), revenueCents: Number(cents ?? 0) });
const from = (days: number) => dayStart(Math.max(1, Math.min(366, Math.floor(days))) - 1);

export type Sales = { shop: boolean; currency: string; all: Part; campaigns: Part; flows: Part; /** Credited to no email. */ rest: Part; /** First orders. */ fresh: Part; /** From people who had ordered before. */ returning: Part };

export async function sales(days: number): Promise<Sales> {
  const { shop, currency, paid } = await paidIn();
  const r = await db.execute<{ source: string; again: boolean | null; n: number; cents: string }>(sql`
    select case when o.campaign_id is null then 'rest' when c.flow_id is null then 'campaigns' else 'flows' end as source,
      case when o.email is not null then exists (select 1 from orders p where p.email = o.email and p.status in (${sql.join(COUNTED.map((x) => sql`${x}`), sql`, `)}) and p.currency = o.currency and (p.placed_at, p.id) < (o.placed_at, o.id)) end as again,
      count(*)::int as n, sum(o.total_cents)::bigint as cents
    from orders o left join campaigns c on c.id = o.campaign_id where ${paid} and o.placed_at >= ${from(days)} group by 1, 2`);
  const sum = (keep: (x: { source: string; again: boolean | null }) => boolean) => r.rows.filter(keep).reduce((a, x) => part(a.orders + Number(x.n), a.revenueCents + Number(x.cents)), part(0, 0));
  return {
    shop,
    currency,
    all: sum(() => true),
    campaigns: sum((x) => x.source === "campaigns"),
    flows: sum((x) => x.source === "flows"),
    rest: sum((x) => x.source === "rest"),
    fresh: sum((x) => x.again === false),
    returning: sum((x) => x.again === true),
  };
}

export type FlowRow = Part & { id: string; name: string; sent: number; clicked: number };
/** Every flow that sent an email or earned something in the period, the best earners first. */
export async function flowSales(days: number): Promise<FlowRow[]> {
  const { paid } = await paidIn();
  const r = await db.execute<{ id: string; name: string; sent: number; clicked: number; orders: number; cents: string }>(sql`
    select f.id, f.name, coalesce(s.sent, 0)::int as sent, coalesce(s.clicked, 0)::int as clicked, coalesce(o.n, 0)::int as orders, coalesce(o.cents, 0)::bigint as cents
    from flows f
    left join (select c.flow_id, count(*) as sent, count(*) filter (where s.first_clicked_at is not null) as clicked from sends s join campaigns c on c.id = s.campaign_id and c.channel = 'email'
      where c.flow_id is not null and s.status in ('sent', 'bounced', 'complained') and s.sent_at >= ${from(days)} group by 1) s on s.flow_id = f.id
    left join (select c.flow_id, count(*) as n, sum(o.total_cents) as cents from orders o join campaigns c on c.id = o.campaign_id
      where c.flow_id is not null and ${paid} and o.placed_at >= ${from(days)} group by 1) o on o.flow_id = f.id
    where s.sent > 0 or o.n > 0 order by cents desc, sent desc, f.name limit 100`);
  return r.rows.map((x) => ({ id: x.id, name: x.name, sent: x.sent, clicked: x.clicked, ...part(x.orders, x.cents) }));
}

export type FormRow = Part & { id: string; name: string; signups: number };
/** Each form's signups in the period, and what everyone who ever signed up through it ordered in the period, after signing up. */
export async function formSales(days: number): Promise<FormRow[]> {
  const { paid } = await paidIn();
  const r = await db.execute<{ id: string; name: string; signups: number; orders: number; cents: string }>(sql`
    with s as materialized (
      select form_id, contact_id, min(at) as at from (
        select form_id, contact_id, created_at as at from site_events where kind = 'form_submit' and contact_id is not null and form_id is not null
        union all select form_id, contact_id, at from form_signups) x group by 1, 2)
    select f.id, f.name, coalesce(a.n, 0)::int as signups, coalesce(b.n, 0)::int as orders, coalesce(b.cents, 0)::bigint as cents
    from forms f
    left join (select form_id, count(*) as n from s where at >= ${from(days)} group by 1) a on a.form_id = f.id
    left join (select s.form_id, count(*) as n, sum(o.total_cents) as cents from s join orders o on o.contact_id = s.contact_id and o.placed_at >= s.at
      where ${paid} and o.placed_at >= ${from(days)} group by 1) b on b.form_id = f.id
    where a.n > 0 or b.n > 0 order by cents desc, signups desc, f.name limit 100`);
  return r.rows.map((x) => ({ id: x.id, name: x.name, signups: x.signups, ...part(x.orders, x.cents) }));
}

export type ProductRow = {
  /** The shop's id. */
  product: string;
  name: string;
  pieces: number;
  orders: number;
  /** Null when the shop did not say what every line cost. */
  revenueCents: number | null;
  /** People who bought it in the last 365 days, and those of them who have it in two orders or more. */
  buyers: number;
  again: number;
};
const YEAR = 365;
/** One row for each line of each paid order that names a product. */
const lines = (paid: ReturnType<typeof sql>, since: ReturnType<typeof sql>) => sql`
  select o.id, o.email, o.placed_at, i ->> 'productId' as pid, i ->> 'name' as name, coalesce((i ->> 'quantity')::numeric, 1) as pieces, (i ->> 'totalCents')::numeric as cents
  from orders o, jsonb_array_elements(o.items) i where ${paid} and o.placed_at >= ${since} and coalesce(i ->> 'productId', '') <> ''`;

export async function productSales(days: number, limit = 100): Promise<ProductRow[]> {
  const { paid } = await paidIn();
  const r = await db.execute<{ pid: string; name: string; pieces: string; orders: number; cents: string | null; buyers: number; again: number }>(sql`
    with l as materialized (${lines(paid, dayStart(YEAR))}),
    now_ as (select pid, (array_agg(name order by placed_at desc))[1] as name, sum(pieces) as pieces, count(distinct id)::int as orders, case when bool_and(cents is not null) then round(sum(cents)) end as cents
      from l where placed_at >= ${from(days)} group by 1),
    people as (select pid, email, count(distinct id) as n from l where email is not null group by 1, 2),
    kept as (select pid, count(*)::int as buyers, (count(*) filter (where n > 1))::int as again from people group by 1)
    select n.pid, coalesce(p.name, n.name, n.pid) as name, n.pieces, n.orders, n.cents, coalesce(k.buyers, 0) as buyers, coalesce(k.again, 0) as again
    from now_ n left join products p on p.external_id = n.pid left join kept k on k.pid = n.pid
    order by n.cents desc nulls last, n.pieces desc, 2 limit ${limit}`);
  return r.rows.map((x) => ({ product: x.pid, name: x.name, pieces: Number(x.pieces), orders: x.orders, revenueCents: x.cents === null ? null : Number(x.cents), buyers: x.buyers, again: x.again }));
}

export type PairRow = { one: string; other: string; people: number };
/** Products the same people bought, each pair once. Counted each night (computeProductPairs). */
export async function boughtTogether(limit = 20): Promise<PairRow[]> {
  const r = await db.execute<PairRow>(sql`
    select a.name as one, b.name as other, x.people from (
      select least(product, other) as a, greatest(product, other) as b, max(people)::int as people from product_pairs group by 1, 2) x
    join products a on a.external_id = x.a join products b on b.external_id = x.b
    order by x.people desc, 1, 2 limit ${limit}`);
  return r.rows.map((x) => ({ one: x.one, other: x.other, people: x.people }));
}

export const FIRST_DAYS = 90;
const FIRST_PEOPLE = 3;
export type FirstPurchases = { people: number; averageCents: number; products: { product: string; name: string; people: number; /** Ordered again within the 90 days. */ again: number; averageCents: number }[] };
/** What people bought in their first order, and what they spent in the 90 days from then. Only people who have had all 90 days. */
export async function firstPurchases(limit = 20): Promise<FirstPurchases> {
  const { paid } = await paidIn();
  const r = await db.execute<{ pid: string | null; name: string | null; people: number; again: number; average: string | null }>(sql`
    with o as materialized (select o.id, o.email, o.placed_at, o.total_cents, o.items, row_number() over (partition by o.email order by o.placed_at, o.id) as nth, min(o.placed_at) over (partition by o.email) as start
      from orders o where ${paid} and o.email is not null),
    w as materialized (select email, sum(total_cents) as cents, count(*) as n from o where start <= now() - make_interval(days => ${FIRST_DAYS}) and placed_at < start + make_interval(days => ${FIRST_DAYS}) group by 1),
    f as (select distinct on (o.email, i ->> 'productId') o.email, i ->> 'productId' as pid, i ->> 'name' as name from o, jsonb_array_elements(o.items) i where o.nth = 1 and coalesce(i ->> 'productId', '') <> '')
    select null as pid, null as name, count(*)::int as people, 0 as again, round(avg(cents)) as average from w
    union all
    (select f.pid, coalesce(max(p.name), max(f.name), f.pid), count(*)::int, (count(*) filter (where w.n > 1))::int, round(avg(w.cents))
      from f join w on w.email = f.email left join products p on p.external_id = f.pid
      group by f.pid having count(*) >= ${FIRST_PEOPLE} order by 5 desc, 3 desc, 2 limit ${limit})`);
  const all = r.rows.find((x) => x.pid === null);
  return {
    people: all?.people ?? 0,
    averageCents: Number(all?.average ?? 0),
    products: r.rows.flatMap((x) => (x.pid === null ? [] : [{ product: x.pid, name: x.name ?? x.pid, people: x.people, again: x.again, averageCents: Number(x.average) }])),
  };
}

export const WINDOWS = [30, 90, 180, 365] as const;
const QUARTERS = 8;
export type Value = {
  currency: string;
  people: number;
  /** What a customer has spent so far, how many orders they made, and what an order comes to. */
  averageCents: number;
  ordersEach: number;
  orderCents: number;
  /** The last 8 quarters with new customers. `after`: the average spent within WINDOWS days of the first order, null until everyone has had that long. */
  quarters: { quarter: string; people: number; firstCents: number; after: (number | null)[] }[];
};
export async function customerValue(now: Date = new Date()): Promise<Value> {
  const { currency, paid } = await paidIn();
  const until = sql`${now.toISOString()}::timestamptz`;
  const r = await db.execute<Record<string, string | null> & { q: string | null }>(sql`
    with o as materialized (select o.email, o.total_cents as cents, o.placed_at as at, min(o.placed_at) over (partition by o.email) as start, row_number() over (partition by o.email order by o.placed_at, o.id) as nth
      from orders o where ${paid} and o.email is not null and o.placed_at <= ${until})
    select null as q, count(*) filter (where nth = 1) as people, count(*) as orders, sum(cents) as cents, null as first, null as w0, null as w1, null as w2, null as w3 from o
    union all
    (select to_char(start at time zone 'utc', 'YYYY"-Q"Q'), count(*) filter (where nth = 1), count(*), sum(cents), sum(cents) filter (where nth = 1),
      ${sql.join(WINDOWS.map((d) => sql`sum(cents) filter (where at < start + make_interval(days => ${d}))`), sql`, `)}
      from o where start >= (date_trunc('quarter', ${until} at time zone 'utc') - make_interval(months => ${(QUARTERS - 1) * 3})) at time zone 'utc' group by 1 order by 1)`);
  const all = r.rows.find((x) => x.q === null);
  const n = (v: string | null | undefined) => Number(v ?? 0);
  const each = (cents: string | null | undefined, by: number) => (by ? Math.round(n(cents) / by) : 0);
  const people = n(all?.people);
  return {
    currency,
    people,
    averageCents: each(all?.cents, people),
    ordersEach: people ? n(all?.orders) / people : 0,
    orderCents: each(all?.cents, n(all?.orders)),
    quarters: r.rows.flatMap((x) => {
      if (!x.q) return [];
      const [year, q] = x.q.split("-Q").map(Number);
      const end = Date.UTC(year, q * 3, 1);
      const who = n(x.people);
      return [{ quarter: x.q, people: who, firstCents: each(x.first, who), after: WINDOWS.map((d, i) => (end + d * 86_400_000 <= now.getTime() ? each(x[`w${i}`], who) : null)) }];
    }),
  };
}
