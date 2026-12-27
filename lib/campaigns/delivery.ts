// How each mail service treats the owner's emails, and how a campaign did against the ones before it.
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { dayStart } from "@/lib/home";

export type MailService = "gmail" | "outlook" | "yahoo" | "apple" | "other";
export type Warning = "complaints" | "bounces" | "opens";
export type Delivery = { provider: MailService; sent: number; bounced: number; complained: number; opened: number; clicked: number; warnings: Warning[] };

const DOMAINS: Record<Exclude<MailService, "other">, string> = {
  gmail: "^(gmail|googlemail)\\.",
  outlook: "^(outlook|hotmail|live|msn)\\.",
  yahoo: "^(yahoo|ymail|rocketmail|aol)\\.",
  apple: "^(icloud|me|mac)\\.com$",
};
const NAMED: Record<keyof typeof DOMAINS, string> = { gmail: "gmail.com", outlook: "outlook.com", yahoo: "yahoo.com", apple: "icloud.com" };
/**
 * What may be kept of a deleted person's address, so that these figures stay the same: "@gmail.com" and the like for the large
 * services, nothing for another domain, which can say who it was.
 */
export function serviceDomain(email: string): string {
  const domain = email.toLowerCase().split("@")[1] ?? "";
  const service = (Object.keys(DOMAINS) as (keyof typeof DOMAINS)[]).find((k) => new RegExp(DOMAINS[k]).test(domain));
  return service ? `@${NAMED[service]}` : "";
}
/** Fewer emails than this, and one person more or less changes the share too much to warn about. */
const ENOUGH = 100;
/** Gmail and Yahoo ask for fewer than 1 report in 1,000 emails. */
const MOST_COMPLAINTS = 0.001;
const MOST_BOUNCES = 0.02;

/** Emails of the last `days` days by the mail service of the address. Company addresses on Google or Microsoft count as "other". */
export async function deliveryByProvider(days: number): Promise<Delivery[]> {
  const service = sql`case ${sql.join(Object.entries(DOMAINS).map(([k, re]) => sql`when split_part(lower(s.email), '@', 2) ~ ${re} then ${k}`), sql` `)} else 'other' end`;
  const r = await db.execute<Omit<Delivery, "warnings">>(sql`
    select ${service} as provider, count(*)::int as sent,
      count(*) filter (where s.status = 'bounced')::int as bounced,
      count(*) filter (where s.status = 'complained')::int as complained,
      count(*) filter (where s.status <> 'bounced' and (s.first_opened_at is not null or s.first_clicked_at is not null))::int as opened,
      count(*) filter (where s.status <> 'bounced' and s.first_clicked_at is not null)::int as clicked
    from sends s where s.phone is null and s.status in ('sent', 'bounced', 'complained') and s.sent_at >= ${dayStart(days - 1)}
    group by 1`);
  const order = [...Object.keys(DOMAINS), "other"];
  const rows = r.rows.sort((a, b) => order.indexOf(a.provider) - order.indexOf(b.provider));
  const openRate = (list: typeof rows) => {
    const delivered = list.reduce((n, x) => n + x.sent - x.bounced, 0);
    return { delivered, rate: delivered ? list.reduce((n, x) => n + x.opened, 0) / delivered : 0 };
  };
  return rows.map((x) => {
    const warnings: Warning[] = [];
    if (x.sent >= ENOUGH) {
      if (x.complained / x.sent > MOST_COMPLAINTS) warnings.push("complaints");
      if (x.bounced / x.sent > MOST_BOUNCES) warnings.push("bounces");
      const [mine, rest] = [openRate([x]), openRate(rows.filter((y) => y !== x))];
      // Read half as often here as everywhere else: the emails probably land in the spam folder.
      if (rest.delivered >= ENOUGH - 10 && mine.rate < rest.rate / 2) warnings.push("opens");
    }
    return { ...x, warnings };
  });
}

export type Usual = { campaigns: number; opened: number; clicked: number; bounced: number; unsubscribed: number };
const BEFORE = 10;
const AT_LEAST = 3;

/** The average shares of the 10 email campaigns sent before this one, or null when there are too few to call anything usual. */
export async function usual(campaignId: string): Promise<Usual | null> {
  const r = await db.execute<Usual>(sql`
    with before as (
      select c.id from campaigns c, campaigns me
      where me.id = ${campaignId} and me.channel = 'email' and me.flow_id is null and c.id <> me.id and c.channel = 'email' and c.flow_id is null and c.status = 'sent' and c.started_at < me.started_at
        and exists (select 1 from sends s where s.campaign_id = c.id and s.status in ('sent', 'complained'))
      order by c.started_at desc limit ${BEFORE}),
    each as (
      select count(*) as sent, count(*) filter (where s.status <> 'bounced') as delivered,
        count(*) filter (where s.first_opened_at is not null) as opened, count(*) filter (where s.first_clicked_at is not null) as clicked,
        count(*) filter (where s.status = 'bounced') as bounced,
        count(*) filter (where exists (select 1 from events e where e.send_id = s.id and e.kind = 'unsubscribe')) as unsubscribed
      from sends s join before b on b.id = s.campaign_id where s.status in ('sent', 'bounced', 'complained') group by s.campaign_id)
    select count(*)::int as campaigns, avg(opened::float8 / delivered) as opened, avg(clicked::float8 / delivered) as clicked,
      avg(bounced::float8 / sent) as bounced, avg(unsubscribed::float8 / delivered) as unsubscribed from each`);
  const u = r.rows[0];
  return u && u.campaigns >= AT_LEAST ? { campaigns: u.campaigns, opened: Number(u.opened), clicked: Number(u.clicked), bounced: Number(u.bounced), unsubscribed: Number(u.unsubscribed) } : null;
}
