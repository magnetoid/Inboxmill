import { desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { orders } from "@/db/schema";
import { getShop } from "./connection";
import { COUNTED } from "./link";

const counted = sql`status in (${sql.join(COUNTED.map((s) => sql`${s}`), sql`, `)})`;
/** Sums are in the shop's own currency. Orders in another currency are left out of them. */
const inCurrency = (currency: string | null) => (currency ? sql`currency = ${currency}` : sql`true`);

export async function shopOverview(days = 30) {
  const shop = await getShop();
  const cur = inCurrency(shop?.currency ?? null);
  const [r] = (
    await db.execute<{ orders: number; revenue: number; c_orders: number; c_revenue: number; products: number; all_orders: number }>(sql`
      select count(*) filter (where recent)::int as orders, coalesce(sum(total_cents) filter (where recent), 0)::bigint as revenue,
        count(*) filter (where recent and campaign_id is not null)::int as c_orders, coalesce(sum(total_cents) filter (where recent and campaign_id is not null), 0)::bigint as c_revenue,
        (select count(*)::int from products) as products, (select count(*)::int from orders) as all_orders
      from (select total_cents, campaign_id, (placed_at > now() - make_interval(days => ${days}) and ${counted} and ${cur}) as recent from orders) o`)
  ).rows;
  return {
    connected: !!shop,
    url: shop?.url ?? null,
    platform: shop?.kind ?? "woocommerce",
    currency: shop?.currency ?? "EUR",
    webhooks: shop?.webhooks ?? false,
    lastSyncAt: shop?.lastSyncAt ?? null,
    lastError: shop?.lastError ?? null,
    orders: r.orders,
    revenueCents: Number(r.revenue),
    fromCampaigns: { orders: r.c_orders, revenueCents: Number(r.c_revenue) },
    products: r.products,
    allOrders: r.all_orders,
  };
}

/** A contact's orders, newest first, with how many count and what they add up to. */
export async function contactOrders(contactId: string, limit = 50) {
  const shop = await getShop();
  const rows = await db.select().from(orders).where(eq(orders.contactId, contactId)).orderBy(desc(orders.placedAt)).limit(limit);
  const [t] = (await db.execute<{ n: number; spent: number }>(sql`select count(*)::int as n, coalesce(sum(total_cents), 0)::bigint as spent from orders where contact_id = ${contactId} and ${counted} and ${inCurrency(shop?.currency ?? null)}`)).rows;
  return { orders: rows, count: t.n, spentCents: Number(t.spent), currency: shop?.currency ?? rows[0]?.currency ?? "EUR" };
}

export type Earned = { orders: number; revenueCents: number };
/** What each flow earned: the orders credited to any of its emails. */
export async function flowRevenue(ids: string[]): Promise<Map<string, Earned>> {
  if (!ids.length) return new Map();
  const cur = inCurrency((await getShop())?.currency ?? null);
  const r = await db.execute<{ id: string; n: number; revenue: number }>(
    sql`select c.flow_id as id, count(*)::int as n, coalesce(sum(o.total_cents), 0)::bigint as revenue from (select * from orders where ${counted} and ${cur}) o join campaigns c on c.id = o.campaign_id
        where c.flow_id in (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)}) group by 1`,
  );
  return new Map(r.rows.map((x) => [x.id, { orders: x.n, revenueCents: Number(x.revenue) }]));
}

/** What the people who signed up through each form have ordered since they did. Somebody who used two forms counts for both. */
export async function formRevenue(ids: string[]): Promise<Map<string, Earned>> {
  if (!ids.length) return new Map();
  const cur = inCurrency((await getShop())?.currency ?? null);
  const wanted = sql`form_id in (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})`;
  const r = await db.execute<{ id: string; n: number; revenue: number }>(
    sql`select f.form_id as id, count(*)::int as n, coalesce(sum(o.total_cents), 0)::bigint as revenue
        from (select form_id, contact_id, min(at) as at from (
                select form_id, contact_id, created_at as at from site_events where kind = 'form_submit' and contact_id is not null and ${wanted}
                union all select form_id, contact_id, at from form_signups where ${wanted}) s group by 1, 2) f
        join (select * from orders where ${counted} and ${cur}) o on o.contact_id = f.contact_id and o.placed_at >= f.at group by 1`,
  );
  return new Map(r.rows.map((x) => [x.id, { orders: x.n, revenueCents: Number(x.revenue) }]));
}

/** What each campaign earned: the counted orders credited to it (lib/shop/link.ts). */
export async function campaignRevenue(ids: string[]): Promise<Map<string, Earned>> {
  const out = new Map<string, Earned>();
  if (!ids.length) return out;
  const shop = await getShop();
  const r = await db.execute<{ campaign_id: string; n: number; revenue: number }>(
    sql`select campaign_id, count(*)::int as n, coalesce(sum(total_cents), 0)::bigint as revenue from orders where campaign_id in (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)}) and ${counted} and ${inCurrency(shop?.currency ?? null)} group by campaign_id`,
  );
  for (const x of r.rows) out.set(x.campaign_id, { orders: x.n, revenueCents: Number(x.revenue) });
  return out;
}

export { money } from "@/lib/money";
