import { sql } from "drizzle-orm";
import { db } from "@/db";
import { funnel, overviewStats, type Funnel } from "@/lib/campaigns/stats";
import { dayStart } from "@/lib/home";
import { getShop } from "@/lib/shop/connection";
import { COUNTED } from "@/lib/shop/link";

export type Report = {
  days: number;
  sent: number;
  delivered: number;
  opened: number;
  clicked: number;
  unsubscribed: number;
  bounced: number;
  newSubscribers: number;
  orders: number;
  revenueCents: number;
  currency: string;
  texts: { sms: number; whatsapp: number; push: number };
  funnel: Funnel;
  daily: { day: string; sent: number; opened: number; clicked: number }[];
  top: { id: string; name: string; flow: boolean; sent: number; opened: number; clicked: number; orders: number; revenueCents: number }[];
};

/** Everything the Reports page shows, for the last 30 or 90 days. Sales are orders within 5 days after a click in an email. */
export async function report(days: 30 | 90): Promise<Report> {
  const shop = await getShop();
  const currency = shop?.currency ?? "EUR";
  // Whole days with today, the same as Home and the chart below.
  const since = dayStart(days - 1);
  const paid = sql`o.status in (${sql.join(COUNTED.map((s) => sql`${s}`), sql`, `)}) and o.currency = ${currency}`;
  const [totals, texts, top, o, steps] = await Promise.all([
    db.execute<Record<string, string>>(sql`
      select
        (select count(*) from sends s where s.phone is null and s.status in ('sent', 'bounced', 'complained') and s.sent_at > ${since}) as sent,
        (select count(*) from sends s where s.phone is null and s.status in ('sent', 'complained') and s.sent_at > ${since}) as delivered,
        (select count(*) from sends s where s.phone is null and s.status = 'bounced' and s.sent_at > ${since}) as bounced,
        (select count(*) from sends s where s.phone is null and s.first_opened_at > ${since}) as opened,
        (select count(*) from sends s where s.phone is null and s.first_clicked_at > ${since}) as clicked,
        (select count(*) from events e where e.kind = 'unsubscribe' and e.created_at > ${since}) as unsubscribed,
        (select count(*) from contacts c where c.status = 'subscribed' and c.created_at > ${since}) as new_subscribers,
        (select count(*) from orders o where o.campaign_id is not null and ${paid} and o.placed_at > ${since}) as orders,
        (select coalesce(sum(o.total_cents), 0)::bigint from orders o where o.campaign_id is not null and ${paid} and o.placed_at > ${since}) as revenue`),
    db.execute<{ channel: string; n: number }>(sql`
      select channel, sum(n)::int as n from (
        select channel, count(*) as n from messages where status = 'sent' and created_at > ${since} group by channel
        union all select c.channel, count(*) from sends s join campaigns c on c.id = s.campaign_id where s.phone is not null and s.status = 'sent' and s.sent_at > ${since} group by c.channel) t
      group by channel`),
    db.execute<{ id: string; name: string; flow: boolean; sent: string; opened: string; clicked: string; orders: string; revenue: string }>(sql`
      select c.id, c.name, c.flow_id is not null as flow,
        (select count(*) from sends s where s.campaign_id = c.id and s.status in ('sent', 'bounced', 'complained') and s.sent_at > ${since}) as sent,
        (select count(*) from sends s where s.campaign_id = c.id and s.first_opened_at > ${since}) as opened,
        (select count(*) from sends s where s.campaign_id = c.id and s.first_clicked_at > ${since}) as clicked,
        (select count(*) from orders o where o.campaign_id = c.id and ${paid} and o.placed_at > ${since}) as orders,
        (select coalesce(sum(o.total_cents), 0)::bigint from orders o where o.campaign_id = c.id and ${paid} and o.placed_at > ${since}) as revenue
      from campaigns c
      where c.channel = 'email' and exists (select 1 from sends s where s.campaign_id = c.id and s.sent_at > ${since})
      order by revenue desc, sent desc, c.created_at desc limit 10`),
    overviewStats(days),
    funnel({ days }),
  ]);
  const t = totals.rows[0];
  const n = (k: string) => Number(t[k] ?? 0);
  const by = (channel: string) => texts.rows.find((r) => r.channel === channel)?.n ?? 0;
  return {
    days,
    sent: n("sent"),
    delivered: n("delivered"),
    opened: n("opened"),
    clicked: n("clicked"),
    unsubscribed: n("unsubscribed"),
    bounced: n("bounced"),
    newSubscribers: n("new_subscribers"),
    orders: n("orders"),
    revenueCents: n("revenue"),
    currency,
    texts: { sms: by("sms"), whatsapp: by("whatsapp"), push: by("push") },
    funnel: steps,
    daily: o.byDay,
    top: top.rows.map((r) => ({ id: r.id, name: r.name, flow: r.flow, sent: Number(r.sent), opened: Number(r.opened), clicked: Number(r.clicked), orders: Number(r.orders), revenueCents: Number(r.revenue) })),
  };
}

export type Cohort = { /** YYYY-MM */ month: string; buyers: number; /** Ordered a second time, at any moment since. */ again: number; /** Ordered in the 1st, 2nd, … month after. Only months that have begun. */ later: number[] };
export const COHORT_MONTHS = 12;

/** Who bought for the first time in each of the last 12 months, and how many of them came back in the months after. */
export async function cohorts(now: Date = new Date()): Promise<Cohort[]> {
  const currency = (await getShop())?.currency ?? "EUR";
  const r = await db.execute<{ first: string; k: number; buyers: number; again: number }>(sql`
    with o as materialized (
      select email, m, count(*)::int as n from (
        select o.email, (extract(year from o.placed_at at time zone 'utc') * 12 + extract(month from o.placed_at at time zone 'utc') - 1)::int as m
        from orders o where o.email is not null and o.currency = ${currency} and o.status in (${sql.join(COUNTED.map((s) => sql`${s}`), sql`, `)}) and o.placed_at <= ${now.toISOString()}::timestamptz) x
      group by email, m),
    f as materialized (select email, min(m) as first, sum(n) as orders from o group by email having min(m) > ${now.getUTCFullYear() * 12 + now.getUTCMonth() - COHORT_MONTHS})
    select f.first, o.m - f.first as k, count(*)::int as buyers, (count(*) filter (where f.orders > 1))::int as again
    from f join o using (email) group by 1, 2`);
  const current = now.getUTCFullYear() * 12 + now.getUTCMonth();
  return Array.from({ length: COHORT_MONTHS }, (_, i) => current - COHORT_MONTHS + 1 + i).flatMap((m) => {
    const at = (k: number) => r.rows.find((x) => Number(x.first) === m && Number(x.k) === k);
    const zero = at(0);
    if (!zero) return [];
    return [{ month: `${Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, "0")}`, buyers: zero.buyers, again: zero.again, later: Array.from({ length: current - m }, (_, k) => at(k + 1)?.buyers ?? 0) }];
  });
}
