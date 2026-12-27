import { sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { dayStart } from "@/lib/home";
import { getShop } from "@/lib/shop/connection";
import { COUNTED } from "@/lib/shop/link";

export type CampaignStats = {
  recipients: number;
  sent: number;
  delivered: number;
  opened: number;
  clicked: number;
  bounced: number;
  unsubscribed: number;
  failed: number;
  unconfirmed: number;
  skipped: number;
  queued: number;
};

const zero = (): CampaignStats => ({ recipients: 0, sent: 0, delivered: 0, opened: 0, clicked: 0, bounced: 0, unsubscribed: 0, failed: 0, unconfirmed: 0, skipped: 0, queued: 0 });

/**
 * Counts for several campaigns at once. "Sent" means handed to the provider; "delivered" leaves out bounces.
 * Unsubscribes are looked up for each email: a list that does not show them asks without.
 */
export async function listStats(ids: string[]): Promise<Map<string, CampaignStats>>;
export async function listStats(ids: string[], opts: { unsubscribed: false }): Promise<Map<string, Omit<CampaignStats, "unsubscribed">>>;
export async function listStats(ids: string[], opts?: { unsubscribed: false }): Promise<Map<string, Omit<CampaignStats, "unsubscribed">>> {
  const empty = () => {
    const { unsubscribed, ...others } = zero();
    return opts ? others : { ...others, unsubscribed };
  };
  const out = new Map(ids.map((id) => [id, empty()]));
  if (!ids.length) return out;
  const list = sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);
  const rows = await db.execute<Record<string, string>>(
    sql`select s.campaign_id as id,
          count(*) as recipients,
          count(*) filter (where s.status in ('sent', 'bounced', 'complained')) as sent,
          count(*) filter (where s.status in ('sent', 'complained')) as delivered,
          count(*) filter (where s.first_opened_at is not null) as opened,
          count(*) filter (where s.first_clicked_at is not null) as clicked,
          count(*) filter (where s.status = 'bounced') as bounced,
          ${opts ? sql`` : sql`count(*) filter (where exists (select 1 from events e where e.send_id = s.id and e.campaign_id = s.campaign_id and e.kind = 'unsubscribe')) as unsubscribed,`}
          count(*) filter (where s.status = 'failed') as failed,
          count(*) filter (where s.status = 'unconfirmed') as unconfirmed,
          count(*) filter (where s.status = 'skipped') as skipped,
          count(*) filter (where s.status in ('queued', 'sending', 'handing')) as queued
        from sends s where s.campaign_id in (${list}) group by s.campaign_id`,
  );
  for (const r of rows.rows) {
    const s = empty();
    for (const k of Object.keys(s) as (keyof typeof s)[]) s[k] = Number(r[k]);
    out.set(r.id, s);
  }
  return out;
}

export async function campaignStats(id: string): Promise<CampaignStats> {
  return (await listStats([id])).get(id)!;
}

export async function linkStats(id: string): Promise<{ url: string; clicks: number; people: number }[]> {
  const rows = await db.execute<{ url: string; clicks: string; people: string }>(
    sql`select l.url, count(e.id) as clicks, count(distinct e.send_id) as people
        from links l left join events e on e.link_id = l.id and e.kind = 'click'
        where l.campaign_id = ${id}
        group by l.id, l.url, l.created_at
        order by count(e.id) desc, l.created_at, l.url`,
  );
  return rows.rows.map((r) => ({ url: r.url, clicks: Number(r.clicks), people: Number(r.people) }));
}

/** Email activity (texts are not in it) for the last `days` days (UTC), today included. Days with nothing are zero. */
export async function overviewStats(days: number): Promise<{ sent: number; delivered: number; opened: number; clicked: number; byDay: { day: string; sent: number; opened: number; clicked: number }[] }> {
  const n = Math.max(1, Math.min(366, Math.floor(days)));
  const from = dayStart(n - 1);
  const rows = await db.execute<{ day: string; sent: string; delivered: string; opened: string; clicked: string }>(
    sql`with d as (
          select generate_series((now() at time zone 'utc')::date - ${n - 1}::int, (now() at time zone 'utc')::date, interval '1 day')::date as day
        ),
        s as (
          select (sent_at at time zone 'utc')::date as day, count(*) as sent, count(*) filter (where status <> 'bounced') as delivered
          from sends where phone is null and status in ('sent', 'bounced', 'complained') and sent_at >= ${from} group by 1),
        o as (select (first_opened_at at time zone 'utc')::date as day, count(*) as opened from sends where phone is null and first_opened_at >= ${from} group by 1),
        c as (select (first_clicked_at at time zone 'utc')::date as day, count(*) as clicked from sends where phone is null and first_clicked_at >= ${from} group by 1)
        select to_char(d.day, 'YYYY-MM-DD') as day, coalesce(s.sent, 0) as sent, coalesce(s.delivered, 0) as delivered,
          coalesce(o.opened, 0) as opened, coalesce(c.clicked, 0) as clicked
        from d left join s on s.day = d.day left join o on o.day = d.day left join c on c.day = d.day order by d.day`,
  );
  const byDay = rows.rows.map((r) => ({ day: r.day, sent: Number(r.sent), opened: Number(r.opened), clicked: Number(r.clicked) }));
  const sum = (k: "sent" | "delivered" | "opened" | "clicked") => rows.rows.reduce((a, r) => a + Number(r[k]), 0);
  return { sent: sum("sent"), delivered: sum("delivered"), opened: sum("opened"), clicked: sum("clicked"), byDay };
}

export const OUTCOMES = ["all", "sent", "opened", "clicked", "bounced", "failed", "skipped", "unconfirmed", "queued"] as const;
export type Outcome = (typeof OUTCOMES)[number];
export type Recipient = { id: string; email: string; contactId: string | null; status: string; error: string | null; sentAt: Date | null; opened: boolean; clicked: boolean };

const outcomeSql: Record<Outcome, SQL> = {
  all: sql`true`,
  sent: sql`status in ('sent', 'complained')`,
  opened: sql`first_opened_at is not null`,
  clicked: sql`first_clicked_at is not null`,
  bounced: sql`status in ('bounced', 'complained')`,
  failed: sql`status = 'failed'`,
  skipped: sql`status = 'skipped'`,
  unconfirmed: sql`status = 'unconfirmed'`,
  queued: sql`status in ('queued', 'sending', 'handing')`,
};

/** One page of a campaign's recipients, optionally only those with a given outcome. */
export async function listRecipients(id: string, outcome: Outcome, page: number, pageSize: number): Promise<{ rows: Recipient[]; total: number }> {
  const where = sql`campaign_id = ${id} and ${outcomeSql[outcome] ?? outcomeSql.all}`;
  const size = Math.max(1, Math.min(200, pageSize));
  const rows = await db.execute<{ id: string; email: string; contact_id: string | null; status: string; error: string | null; sent_at: Date | null; opened: boolean; clicked: boolean }>(
    sql`select id, email, contact_id, status, error, sent_at, first_opened_at is not null as opened, first_clicked_at is not null as clicked
        from sends where ${where} order by email limit ${size} offset ${(Math.max(1, page) - 1) * size}`,
  );
  const total = await db.execute<{ n: string }>(sql`select count(*) as n from sends where ${where}`);
  return {
    total: Number(total.rows[0].n),
    rows: rows.rows.map((r) => ({ id: r.id, email: r.email, contactId: r.contact_id, status: r.status, error: r.error, sentAt: r.sent_at ? new Date(r.sent_at) : null, opened: r.opened, clicked: r.clicked })),
  };
}

export type Funnel = { sent: number; delivered: number; opened: number; clicked: number; ordered: number };
/**
 * The same emails followed from sent to ordered, for one campaign or for everything sent in the last `days` days.
 * A click counts as an open too: many mail apps hide opens. Ordered: an order credited to this very email because of a click (`attribute`).
 * Orders credited to an open are left out, so every step is part of the one before it.
 */
export async function funnel(of: { campaignId: string } | { days: number }): Promise<Funnel> {
  const currency = (await getShop())?.currency ?? "EUR";
  const where = "campaignId" in of ? sql`s.campaign_id = ${of.campaignId}` : sql`s.sent_at >= ${dayStart(of.days - 1)} and s.phone is null`;
  const r = await db.execute<Record<keyof Funnel, number>>(sql`
    select count(*)::int as sent,
      count(*) filter (where s.status <> 'bounced')::int as delivered,
      count(*) filter (where s.status <> 'bounced' and (s.first_opened_at is not null or s.first_clicked_at is not null))::int as opened,
      count(*) filter (where s.status <> 'bounced' and s.first_clicked_at is not null)::int as clicked,
      count(*) filter (where s.status <> 'bounced' and s.first_clicked_at is not null and exists (
        select 1 from orders o where o.send_id = s.id and o.credited_by = 'click'
          and o.currency = ${currency} and o.status in (${sql.join(COUNTED.map((x) => sql`${x}`), sql`, `)})))::int as ordered
    from sends s where s.status in ('sent', 'bounced', 'complained') and ${where}`);
  return r.rows[0];
}

/** For each version of a campaign: how many got it, and how many of them clicked each link. Who got the winner counts with it. */
export async function clicksBySide(id: string): Promise<Record<"a" | "b", { delivered: number; people: Map<string, number> }>> {
  const side = sql`coalesce(s.variant, c.ab_winner, 'a')`;
  const [got, clicked] = await Promise.all([
    db.execute<{ side: "a" | "b"; n: number }>(sql`select ${side} as side, count(*)::int as n from sends s join campaigns c on c.id = s.campaign_id where s.campaign_id = ${id} and s.status in ('sent', 'complained') group by 1`),
    db.execute<{ side: "a" | "b"; url: string; n: number }>(sql`
      select ${side} as side, l.url, count(distinct e.send_id)::int as n from events e
      join sends s on s.id = e.send_id join campaigns c on c.id = s.campaign_id join links l on l.id = e.link_id
      where e.campaign_id = ${id} and e.kind = 'click' group by 1, 2`),
  ]);
  const of = (v: "a" | "b") => ({ delivered: got.rows.find((x) => x.side === v)?.n ?? 0, people: new Map(clicked.rows.filter((x) => x.side === v).map((x) => [x.url, x.n])) });
  return { a: of("a"), b: of("b") };
}
