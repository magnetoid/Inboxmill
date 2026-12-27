// The figures on Home. Days are UTC. Money is paid orders in the shop's currency;
// "earned" means credited to an email: the buyer clicked in it at most 5 days before ordering.
import { sunset } from "@/lib/contacts/quiet";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { contacts } from "@/db/schema";
import { hasAddress } from "@/lib/campaigns/preflight";
import { getActiveProviderRow } from "@/lib/providers";
import { getShop } from "@/lib/shop/connection";
import { COUNTED } from "@/lib/shop/link";
import { getFormat, getT } from "@/lib/i18n/server";
import { m } from "@/lib/i18n/translate";

const DELIVERED_OR_BOUNCED = sql`('sent', 'bounced', 'complained')`;
/** SMS and WhatsApp campaigns write to `sends` too; only emails count here. */
const EMAIL = sql`join campaigns ec on ec.id = s.campaign_id and ec.channel = 'email'`;
const clamp = (n: number) => Math.max(1, Math.min(366, Math.floor(n)));
const today = sql`(now() at time zone 'utc')::date`;
/** The start of the day `back` days before today, UTC, as a timestamp. */
export const dayStart = (back: number) => sql`((${today} - ${back}::int)::timestamp at time zone 'utc')`;

export async function paidIn() {
  const shop = await getShop();
  const currency = shop?.currency ?? "EUR";
  const paid = sql`o.status in (${sql.join(COUNTED.map((s) => sql`${s}`), sql`, `)}) and o.currency = ${currency}`;
  return { shop: !!shop, currency, paid };
}

export type Totals = { earnedCents: number; orders: number; sent: number; storeCents: number };
export type HomeSales = {
  shop: boolean;
  currency: string;
  days: string[];
  /** Per day, in cents: the whole shop and the part earned by emails. */
  store: number[];
  mill: number[];
  /** Per day: orders earned by emails, and emails sent. */
  orders: number[];
  sent: number[];
  now: Totals;
  before: Totals;
  split: Record<"flows" | "campaigns", { earnedCents: number; orders: number; sent: number }>;
};

/** Sales for the last `days` days (today included) and the same number of days before them. */
export async function homeSales(days: number): Promise<HomeSales> {
  const n = clamp(days);
  const { shop, currency, paid } = await paidIn();
  const from = dayStart(2 * n - 1);
  const nowFrom = dayStart(n - 1);
  const [series, splitOrders, splitSends] = await Promise.all([
    db.execute<{ day: string; store: string; mill: string; orders: number; sent: number }>(sql`
      with d as (select generate_series(${today} - ${2 * n - 1}::int, ${today}, interval '1 day')::date as day),
      o as (
        select (o.placed_at at time zone 'utc')::date as day, sum(o.total_cents) as store,
          sum(o.total_cents) filter (where o.campaign_id is not null) as mill, count(*) filter (where o.campaign_id is not null) as orders
        from orders o where ${paid} and o.placed_at >= ${from} group by 1),
      s as (select (s.sent_at at time zone 'utc')::date as day, count(*) as sent from sends s ${EMAIL} where s.status in ${DELIVERED_OR_BOUNCED} and s.sent_at >= ${from} group by 1)
      select to_char(d.day, 'YYYY-MM-DD') as day, coalesce(o.store, 0)::bigint as store, coalesce(o.mill, 0)::bigint as mill,
        coalesce(o.orders, 0)::int as orders, coalesce(s.sent, 0)::int as sent
      from d left join o on o.day = d.day left join s on s.day = d.day order by d.day`),
    db.execute<{ flow: boolean; earned: string; orders: number }>(sql`
      select c.flow_id is not null as flow, sum(o.total_cents)::bigint as earned, count(*)::int as orders
      from orders o join campaigns c on c.id = o.campaign_id where ${paid} and o.placed_at >= ${nowFrom} group by 1`),
    db.execute<{ flow: boolean; sent: number }>(sql`
      select c.flow_id is not null as flow, count(*)::int as sent
      from sends s join campaigns c on c.id = s.campaign_id and c.channel = 'email' where s.status in ${DELIVERED_OR_BOUNCED} and s.sent_at >= ${nowFrom} group by 1`),
  ]);
  const rows = series.rows.map((r) => ({ day: r.day, store: Number(r.store), mill: Number(r.mill), orders: Number(r.orders), sent: Number(r.sent) }));
  const older = rows.slice(0, n);
  const recent = rows.slice(n);
  const total = (a: typeof rows): Totals => ({
    earnedCents: a.reduce((x, r) => x + r.mill, 0),
    orders: a.reduce((x, r) => x + r.orders, 0),
    sent: a.reduce((x, r) => x + r.sent, 0),
    storeCents: a.reduce((x, r) => x + r.store, 0),
  });
  const part = (flow: boolean) => {
    const o = splitOrders.rows.find((r) => r.flow === flow);
    return { earnedCents: Number(o?.earned ?? 0), orders: Number(o?.orders ?? 0), sent: Number(splitSends.rows.find((r) => r.flow === flow)?.sent ?? 0) };
  };
  return {
    shop,
    currency,
    days: recent.map((r) => r.day),
    store: recent.map((r) => r.store),
    mill: recent.map((r) => r.mill),
    orders: recent.map((r) => r.orders),
    sent: recent.map((r) => r.sent),
    now: total(recent),
    before: total(older),
    split: { flows: part(true), campaigns: part(false) },
  };
}

export type FlowSales = { id: string; name: string; status: string; sent: number; clicked: number; orders: number; earnedCents: number };

/** Up to 5 flows that sent email or earned in the period, the best earners first. */
export async function topFlows(days: number, limit = 5): Promise<FlowSales[]> {
  const { paid } = await paidIn();
  const from = dayStart(clamp(days) - 1);
  const r = await db.execute<{ id: string; name: string; status: string; sent: number; clicked: number; orders: number; earned: string }>(sql`
    select * from (
      select f.id, f.name, f.status,
        coalesce(s.sent, 0)::int as sent, coalesce(s.clicked, 0)::int as clicked, coalesce(o.orders, 0)::int as orders, coalesce(o.earned, 0)::bigint as earned
      from flows f
      left join (
        select c.flow_id, count(*) as sent, count(*) filter (where s.first_clicked_at is not null) as clicked
        from sends s join campaigns c on c.id = s.campaign_id and c.channel = 'email'
        where c.flow_id is not null and s.status in ${DELIVERED_OR_BOUNCED} and s.sent_at >= ${from} group by 1) s on s.flow_id = f.id
      left join (
        select c.flow_id, count(*) as orders, sum(o.total_cents) as earned
        from orders o join campaigns c on c.id = o.campaign_id
        where c.flow_id is not null and ${paid} and o.placed_at >= ${from} group by 1) o on o.flow_id = f.id
    ) x where sent > 0 or orders > 0
    order by earned desc, sent desc, name limit ${limit}`);
  return r.rows.map((x) => ({ id: x.id, name: x.name, status: x.status, sent: Number(x.sent), clicked: Number(x.clicked), orders: Number(x.orders), earnedCents: Number(x.earned) }));
}

/**
 * Subscribed contacts now, and how many joined (added, not waiting to confirm) and left (unsubscribed, bounced
 * or complained) in the period. `daily` estimates the subscribed count at the end of each day, working back from now.
 * An estimate: suppressions are kept by address, a resubscribe removes one, and a contact imported as unsubscribed counts as joined and left.
 */
export async function audienceChange(days: number): Promise<{ subscribed: number; joined: number; left: number; daily: number[] }> {
  const n = clamp(days);
  const from = dayStart(n - 1);
  const [[{ subscribed }], series] = await Promise.all([
    db.execute<{ subscribed: number }>(sql`select count(*)::int as subscribed from contacts where status = 'subscribed'`).then((r) => r.rows),
    db.execute<{ joined: number; left: number }>(sql`
      with d as (select generate_series(${today} - ${n - 1}::int, ${today}, interval '1 day')::date as day),
      j as (select (created_at at time zone 'utc')::date as day, count(*) as n from contacts where status <> 'pending' and created_at >= ${from} group by 1),
      l as (select (created_at at time zone 'utc')::date as day, count(*) as n from suppressions where created_at >= ${from} group by 1)
      select coalesce(j.n, 0)::int as joined, coalesce(l.n, 0)::int as left
      from d left join j on j.day = d.day left join l on l.day = d.day order by d.day`),
  ]);
  const days_ = series.rows.map((r) => ({ joined: Number(r.joined), left: Number(r.left) }));
  const daily = new Array<number>(n);
  let level = subscribed;
  for (let i = n - 1; i >= 0; i--) {
    daily[i] = Math.max(0, level);
    level = level - days_[i].joined + days_[i].left;
  }
  return { subscribed, joined: days_.reduce((x, d) => x + d.joined, 0), left: days_.reduce((x, d) => x + d.left, 0), daily };
}

/** Joined and left per week (weeks start on Monday, UTC), oldest first, this week last. */
export async function growth(weeks = 12): Promise<{ week: string; joined: number; left: number }[]> {
  const n = Math.max(1, Math.min(104, Math.floor(weeks)));
  const r = await db.execute<{ week: string; joined: number; left: number }>(sql`
    with w as (select generate_series(date_trunc('week', ${today}) - make_interval(weeks => ${n - 1}), date_trunc('week', ${today}), interval '1 week')::date as week),
    j as (select date_trunc('week', (created_at at time zone 'utc')::date)::date as week, count(*) as n from contacts where status <> 'pending' group by 1),
    l as (select date_trunc('week', (created_at at time zone 'utc')::date)::date as week, count(*) as n from suppressions group by 1)
    select to_char(w.week, 'YYYY-MM-DD') as week, coalesce(j.n, 0)::int as joined, coalesce(l.n, 0)::int as left
    from w left join j on j.week = w.week left join l on l.week = w.week order by w.week`);
  return r.rows.map((x) => ({ week: x.week, joined: Number(x.joined), left: Number(x.left) }));
}

/** Subscribed contacts who got at least 3 emails in the last 120 days and opened or clicked none of them. */
async function sleepers(): Promise<number> {
  const r = await db.execute<{ n: number }>(sql`
    select count(*)::int as n from (
      select s.contact_id from sends s ${EMAIL} join contacts c on c.id = s.contact_id and c.status = 'subscribed'
      where s.status in ('sent', 'complained') and s.sent_at > now() - interval '120 days'
      group by s.contact_id
      having count(*) >= 3 and bool_and(s.first_opened_at is null and s.first_clicked_at is null)) x`);
  return Number(r.rows[0]?.n ?? 0);
}

export type Health = { sent: number; delivered: number; bounced: number; complained: number; sleepers: number };

/** Emails that left in the period: how many arrived, bounced or were marked as spam. */
export async function sendingHealth(days: number): Promise<Health> {
  const from = dayStart(clamp(days) - 1);
  const [r, sleeping] = await Promise.all([
    db.execute<{ sent: number; delivered: number; bounced: number; complained: number }>(sql`
      select count(*)::int as sent, count(*) filter (where s.status in ('sent', 'complained'))::int as delivered,
        count(*) filter (where s.status = 'bounced')::int as bounced, count(*) filter (where s.status = 'complained')::int as complained
      from sends s ${EMAIL} where s.status in ${DELIVERED_OR_BOUNCED} and s.sent_at >= ${from}`),
    sleepers(),
  ]);
  const x = r.rows[0];
  return { sent: Number(x.sent), delivered: Number(x.delivered), bounced: Number(x.bounced), complained: Number(x.complained), sleepers: sleeping };
}

/**
 * Whether Home has figures to show, and whether the first steps are behind the owner. Looks at what was really sent: the emails of
 * a paused flow are drafts again, but what they did still counts.
 */
export async function homeState(): Promise<{ started: boolean; figures: boolean }> {
  const [r] = (
    await db.execute<{ started: boolean; shop: boolean }>(sql`
      select exists (select 1 from sends where sent_at is not null) or exists (select 1 from campaigns where status in ('sending', 'paused', 'sent')) as started, exists (select 1 from orders) as shop`)
  ).rows;
  return { started: r.started, figures: r.started || r.shop };
}

/** Which of the steps before a first campaign are done. A provider that refused its details at the last check is not. */
export async function firstSteps(): Promise<{ provider: boolean; address: boolean; contacts: boolean }> {
  const [provider, address, people] = await Promise.all([getActiveProviderRow(), hasAddress(), db.select({ id: contacts.id }).from(contacts).limit(1)]);
  return { provider: !!provider && !provider.lastError, address, contacts: people.length > 0 };
}

/** Live flows with a paused email: people go past it without getting it. */
export async function stoppedFlows(): Promise<{ id: string; name: string; emails: number }[]> {
  const r = await db.execute<{ id: string; name: string; emails: number }>(
    sql`select f.id, f.name, count(*)::int as emails from campaigns c join flows f on f.id = c.flow_id where f.status = 'live' and c.status = 'paused' group by f.id, f.name order by f.name`,
  );
  return r.rows.map((x) => ({ id: x.id, name: x.name, emails: Number(x.emails) }));
}

export type Upcoming = { kind: "campaign" | "social"; id: string; name: string; at: Date; detail: string };

const CHANNEL: Record<string, string> = { email: m("Email campaign"), sms: m("SMS campaign"), whatsapp: m("WhatsApp campaign") };
const SOCIAL_POST = m("Social post");
const short = (t: string) => {
  const one = t.replace(/\s+/g, " ").trim();
  return one.length > 60 ? `${one.slice(0, 57)}…` : one || SOCIAL_POST;
};

/** Campaigns and social posts scheduled for the next 14 days, soonest first. */
export async function comingUp(limit = 6): Promise<Upcoming[]> {
  const r = await db.execute<{ kind: "campaign" | "social"; id: string; name: string; at: string | Date; channel: string | null }>(sql`
    select * from (
      select 'campaign' as kind, id, name, scheduled_at as at, channel from campaigns
      where status = 'scheduled' and flow_id is null and scheduled_at >= now() and scheduled_at < now() + interval '14 days'
      union all
      select 'social' as kind, id, text as name, scheduled_at as at, null as channel from social_posts
      where status = 'scheduled' and scheduled_at >= now() and scheduled_at < now() + interval '14 days'
    ) x order by at limit ${limit}`);
  return r.rows.map((x) => ({
    kind: x.kind,
    id: x.id,
    name: x.kind === "social" ? short(x.name) : x.name,
    at: new Date(x.at),
    detail: x.kind === "social" ? SOCIAL_POST : (CHANNEL[x.channel ?? "email"] ?? m("Campaign")),
  }));
}

export type Suggestion = { key: "welcome" | "cart" | "winback" | "sleepers"; title: string; body: string; href: string; action: string };
/** Up to 3 things worth doing, worked out by fixed rules from the owner's own data. */
export async function suggestions(): Promise<Suggestion[]> {
  const [live, shop, lost, sleeping] = await Promise.all([
    db.execute<{ t: string }>(sql`select distinct trigger->>'type' as t from flows where status = 'live'`).then((r) => new Set(r.rows.map((x) => x.t))),
    getShop(),
    db.execute<{ n: number }>(sql`select count(*)::int as n from predictions p join contacts c on c.id = p.contact_id where p.risk = 'high' and c.status = 'subscribed'`).then((r) => Number(r.rows[0]?.n ?? 0)),
    sleepers(),
  ]);
  const t = await getT();
  const f = await getFormat();
  const out: Suggestion[] = [];
  if (!live.has("subscribed"))
    out.push({ key: "welcome", title: t("Turn on a welcome email"), body: t("No live flow starts when someone subscribes. A welcome email reaches people while they are still interested."), href: "/flows", action: t("Open Flows") });
  if (shop && !live.has("cart_abandoned"))
    out.push({ key: "cart", title: t("Remind people about their cart"), body: t("Your shop is connected, but no live flow writes to people who leave items in their cart."), href: "/flows", action: t("Open Flows") });
  if (lost > 0 && !live.has("no_order"))
    out.push({ key: "winback", title: t("Win back {n, plural, one {1 customer} other {{count} customers}} who are probably lost", { n: lost, count: f.number(lost) }), body: t("Since their last order, three times their usual gap between orders has passed. A flow that starts when someone has not ordered can write to them."), href: "/flows", action: t("Open Flows") });
  if (sleeping > 0 && !(await sunset()).months)
    out.push({ key: "sleepers", title: t("Stop writing to {n, plural, one {1 person} other {{count} people}} who never open", { n: sleeping, count: f.number(sleeping) }), body: t("They got 3 or more emails in the last 120 days and opened none. Mailing them makes mail providers trust your other emails less."), href: "/settings#quiet", action: t("Leave them out") });
  return out.slice(0, 3);
}
