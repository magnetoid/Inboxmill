import { sql } from "drizzle-orm";
import { db } from "@/db";
import { overviewStats } from "@/lib/campaigns/stats";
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
  daily: { day: string; sent: number; opened: number; clicked: number }[];
  top: { id: string; name: string; flow: boolean; sent: number; opened: number; clicked: number; orders: number; revenueCents: number }[];
};

/** Everything the Reports page shows, for the last 30 or 90 days. Sales are orders within 5 days after a click in an email. */
export async function report(days: 30 | 90): Promise<Report> {
  const shop = await getShop();
  const currency = shop?.currency ?? "EUR";
  const since = sql`now() - make_interval(days => ${days})`;
  const paid = sql`o.status in (${sql.join(COUNTED.map((s) => sql`${s}`), sql`, `)}) and o.currency = ${currency}`;
  const [totals, texts, top, o] = await Promise.all([
    db.execute<Record<string, string>>(sql`
      select
        (select count(*) from sends s where s.status in ('sent', 'bounced', 'complained') and s.sent_at > ${since}) as sent,
        (select count(*) from sends s where s.status in ('sent', 'complained') and s.sent_at > ${since}) as delivered,
        (select count(*) from sends s where s.status = 'bounced' and s.sent_at > ${since}) as bounced,
        (select count(*) from sends s where s.first_opened_at > ${since}) as opened,
        (select count(*) from sends s where s.first_clicked_at > ${since}) as clicked,
        (select count(*) from events e where e.kind = 'unsubscribe' and e.created_at > ${since}) as unsubscribed,
        (select count(*) from contacts c where c.status = 'subscribed' and c.created_at > ${since}) as new_subscribers,
        (select count(*) from orders o where o.campaign_id is not null and ${paid} and o.placed_at > ${since}) as orders,
        (select coalesce(sum(o.total_cents), 0)::bigint from orders o where o.campaign_id is not null and ${paid} and o.placed_at > ${since}) as revenue`),
    db.execute<{ channel: string; n: number }>(sql`select channel, count(*)::int as n from messages where status = 'sent' and created_at > ${since} group by channel`),
    db.execute<{ id: string; name: string; flow: boolean; sent: string; opened: string; clicked: string; orders: string; revenue: string }>(sql`
      select c.id, c.name, c.flow_id is not null as flow,
        (select count(*) from sends s where s.campaign_id = c.id and s.status in ('sent', 'bounced', 'complained') and s.sent_at > ${since}) as sent,
        (select count(*) from sends s where s.campaign_id = c.id and s.first_opened_at > ${since}) as opened,
        (select count(*) from sends s where s.campaign_id = c.id and s.first_clicked_at > ${since}) as clicked,
        (select count(*) from orders o where o.campaign_id = c.id and ${paid} and o.placed_at > ${since}) as orders,
        (select coalesce(sum(o.total_cents), 0)::bigint from orders o where o.campaign_id = c.id and ${paid} and o.placed_at > ${since}) as revenue
      from campaigns c
      where exists (select 1 from sends s where s.campaign_id = c.id and s.sent_at > ${since})
      order by revenue desc, sent desc, c.created_at desc limit 10`),
    overviewStats(days),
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
    daily: o.byDay,
    top: top.rows.map((r) => ({ id: r.id, name: r.name, flow: r.flow, sent: Number(r.sent), opened: Number(r.opened), clicked: Number(r.clicked), orders: Number(r.orders), revenueCents: Number(r.revenue) })),
  };
}
