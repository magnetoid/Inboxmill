// Holding a share of people back, and what the difference in their orders says about a campaign or a flow.
import { eq, sql, type SQL } from "drizzle-orm";
import { db, type Tx } from "@/db";
import { campaignHoldouts, campaigns, flows } from "@/db/schema";
import { getShop } from "@/lib/shop/connection";
import { COUNTED } from "@/lib/shop/link";
import { heldOf } from "./holdout-types";

export const HOLDOUT_INVALID = "Hold back between 0 and 50% of people.";
export const isHoldout = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= 50;

/**
 * Moves the campaign's share from the recipient list to those held back, at random. Safe to run again: it only makes up the
 * difference, so a share changed on a schedule whose list is already fixed still counts. Returns how many are held back,
 * and how many came back onto the list: those have no sending time of their own yet.
 */
export async function holdBack(tx: Tx, c: { id: string; holdoutPercent: number; channel: string }): Promise<{ held: number; back: number }> {
  const [n] = (
    await tx.execute<{ listed: number; held: number }>(
      sql`select (select count(*) from sends where campaign_id = ${c.id})::int as listed, (select count(*) from campaign_holdouts where campaign_id = ${c.id})::int as held`,
    )
  ).rows;
  const want = heldOf(n.listed + n.held, c.holdoutPercent);
  if (want > n.held)
    await tx.execute(sql`
      with pick as (select id from sends where campaign_id = ${c.id} and status = 'queued' and variant is null and contact_id is not null order by random() limit ${want - n.held}),
      gone as (delete from sends using pick where sends.id = pick.id returning sends.contact_id)
      insert into campaign_holdouts (campaign_id, contact_id) select ${c.id}::uuid, contact_id from gone on conflict do nothing`);
  if (want < n.held)
    await tx.execute(sql`
      with back as (
        delete from campaign_holdouts where campaign_id = ${c.id} and contact_id in (select contact_id from campaign_holdouts where campaign_id = ${c.id} order by random() limit ${n.held - want})
        returning contact_id)
      insert into sends (campaign_id, contact_id, email, phone)
      select ${c.id}::uuid, k.id, k.email, ${c.channel === "email" ? sql`null` : sql`k.phone`} from back join contacts k on k.id = back.contact_id on conflict do nothing`);
  return { held: want, back: Math.max(0, n.held - want) };
}

/** The list of a cancelled or moved schedule goes, and with it who was held back. */
export const dropHoldouts = (tx: Tx, campaignId: string) => tx.delete(campaignHoldouts).where(eq(campaignHoldouts.campaignId, campaignId));

/** Orders this many days after the start (or after someone entered the flow) are compared. */
export const HOLDOUT_DAYS = 14;
type Group = { people: number; buyers: number; revenueCents: number; perPersonCents: number };
export type HoldoutResult = {
  got: Group;
  held: Group;
  currency: string;
  /** What the email added in all, at the difference for each person. Below zero when those held back spent more. */
  extraCents: number;
  /** early: too few people or orders to say. chance: the difference is small enough to be luck. real: larger than luck explains 19 times out of 20. */
  verdict: "early" | "chance" | "real";
  /** Orders still count until then. Null for a flow, or once the days are over. */
  openUntil: Date | null;
};

/** `people` gives each person once: contact_id, held, since. */
async function compare(people: SQL, openUntil: Date | null): Promise<HoldoutResult> {
  const currency = (await getShop())?.currency ?? "EUR";
  const r = await db.execute<{ held: boolean; people: number; buyers: number; revenue: string; avg: string; var: string | null }>(sql`
    with g as materialized (${people}),
    x as (
      select g.held, coalesce(sum(o.total_cents), 0)::bigint as cents, count(o.id) as orders from g
      left join orders o on o.contact_id = g.contact_id and o.placed_at >= g.since and o.placed_at < g.since + make_interval(days => ${HOLDOUT_DAYS})
        and o.currency = ${currency} and o.status in (${sql.join(COUNTED.map((s) => sql`${s}`), sql`, `)})
      group by g.contact_id, g.held)
    select held, count(*)::int as people, count(*) filter (where orders > 0)::int as buyers, sum(cents) as revenue, avg(cents) as avg, var_samp(cents) as var from x group by held`);
  const of = (held: boolean) => {
    const g = r.rows.find((x) => x.held === held);
    return { people: g?.people ?? 0, buyers: g?.buyers ?? 0, revenueCents: Number(g?.revenue ?? 0), perPersonCents: Number(g?.avg ?? 0), spread: Number(g?.var ?? 0) };
  };
  const { spread: va, ...got } = of(false);
  const { spread: vb, ...held } = of(true);
  const diff = got.perPersonCents - held.perPersonCents;
  const early = got.people < 100 || held.people < 100 || got.buyers + held.buyers < 20;
  const error = Math.sqrt(va / Math.max(1, got.people) + vb / Math.max(1, held.people));
  return { got, held, currency, extraCents: Math.round(diff * got.people), verdict: early ? "early" : error > 0 && Math.abs(diff) / error >= 1.96 ? "real" : "chance", openUntil };
}

/**
 * Everyone on the list counts, also those skipped or whose email bounced: leaving them out of one group only would make
 * the two groups different people. Null when nobody was held back or the campaign has not started.
 */
export async function campaignHoldout(id: string): Promise<HoldoutResult | null> {
  const [c] = await db.select({ startedAt: campaigns.startedAt }).from(campaigns).where(eq(campaigns.id, id));
  const [any] = await db.select({ id: campaignHoldouts.contactId }).from(campaignHoldouts).where(eq(campaignHoldouts.campaignId, id)).limit(1);
  if (!c?.startedAt || !any) return null;
  const since = sql`${c.startedAt.toISOString()}::timestamptz`;
  const end = new Date(c.startedAt.getTime() + HOLDOUT_DAYS * 86_400_000);
  return compare(
    sql`select contact_id, false as held, ${since} as since from sends where campaign_id = ${id} and contact_id is not null
        union all select contact_id, true, ${since} from campaign_holdouts where campaign_id = ${id}`,
    end.getTime() > Date.now() ? end : null,
  );
}

/** For a flow: everyone who entered since the share was set, from the first time they entered. */
export async function flowHoldout(id: string): Promise<HoldoutResult | null> {
  const [f] = await db.select({ percent: flows.holdoutPercent, since: flows.holdoutSince }).from(flows).where(eq(flows.id, id));
  if (!f?.percent || !f.since) return null;
  return compare(
    sql`select distinct on (contact_id) contact_id, held_out as held, entered_at as since from flow_runs
        where flow_id = ${id} and entered_at >= ${f.since.toISOString()}::timestamptz and not (status = 'waiting' and step = 0 and step_id is null)
        order by contact_id, entered_at`,
    null,
  );
}
