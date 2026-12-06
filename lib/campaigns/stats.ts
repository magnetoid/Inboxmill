import { sql, type SQL } from "drizzle-orm";
import { db } from "@/db";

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

/** Counts for several campaigns at once. "Sent" means handed to the provider; "delivered" leaves out bounces. */
export async function listStats(ids: string[]): Promise<Map<string, CampaignStats>> {
  const out = new Map(ids.map((id) => [id, zero()]));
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
          count(*) filter (where exists (select 1 from events e where e.send_id = s.id and e.campaign_id = s.campaign_id and e.kind = 'unsubscribe')) as unsubscribed,
          count(*) filter (where s.status = 'failed') as failed,
          count(*) filter (where s.status = 'unconfirmed') as unconfirmed,
          count(*) filter (where s.status = 'skipped') as skipped,
          count(*) filter (where s.status in ('queued', 'sending', 'handing')) as queued
        from sends s where s.campaign_id in (${list}) group by s.campaign_id`,
  );
  for (const r of rows.rows) {
    const s = zero();
    for (const k of Object.keys(s) as (keyof CampaignStats)[]) s[k] = Number(r[k]);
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

/** Email activity for the last `days` days (UTC), today included. Days with nothing are zero. */
export async function overviewStats(days: number): Promise<{ sent: number; delivered: number; opened: number; clicked: number; byDay: { day: string; sent: number; opened: number; clicked: number }[] }> {
  const n = Math.max(1, Math.min(366, Math.floor(days)));
  const rows = await db.execute<{ day: string; sent: string; delivered: string; opened: string; clicked: string }>(
    sql`with d as (
          select generate_series((now() at time zone 'utc')::date - ${n - 1}::int, (now() at time zone 'utc')::date, interval '1 day')::date as day
        )
        select to_char(d.day, 'YYYY-MM-DD') as day,
          (select count(*) from sends s where s.status in ('sent', 'bounced', 'complained') and (s.sent_at at time zone 'utc')::date = d.day) as sent,
          (select count(*) from sends s where s.status in ('sent', 'complained') and (s.sent_at at time zone 'utc')::date = d.day) as delivered,
          (select count(*) from sends s where (s.first_opened_at at time zone 'utc')::date = d.day) as opened,
          (select count(*) from sends s where (s.first_clicked_at at time zone 'utc')::date = d.day) as clicked
        from d order by d.day`,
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
