import { desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { contacts, predictions } from "@/db/schema";
import { COUNTED } from "@/lib/shop/link";
import { CUSTOMER_GROUPS, groupOf, type CustomerGroup } from "./groups";
import { getShop } from "@/lib/shop/connection";

export type Risk = "low" | "medium" | "high";
export type Prediction = { orders: number; avgOrderCents: number; gapDays: number; lastOrderAt: Date; nextOrderAt: Date; risk: Risk; group: CustomerGroup | null; expectedCents: number; currency: string };

const DAY = 86_400_000;
/** Used while the shop has too few repeat orders to know its own rhythm. */
const FALLBACK_GAP = 60;
const MIN_GAPS = 5;
/** How likely someone at this risk is to come back at all. */
const COMES_BACK: Record<Risk, number> = { low: 0.9, medium: 0.5, high: 0.15 };

const median = (sorted: number[]) => (sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2);
export const riskOf = (daysSince: number, gapDays: number): Risk => (daysSince / gapDays >= 3 ? "high" : daysSince / gapDays >= 1.5 ? "medium" : "low");

/**
 * Works out, for every contact with a paid order in the shop's currency, when they will probably order next,
 * how likely they are to be lost, and what they will probably spend in the next 12 months.
 * Plain arithmetic on the order history, the same every time it runs. Returns how many people got a prediction.
 */
export async function computePredictions(now: Date = new Date()): Promise<number> {
  const shop = await getShop();
  const rows = shop
    ? (
        await db.execute<{ contact_id: string; placed_at: string; total_cents: string }>(sql`
          select contact_id, placed_at, total_cents from orders
          where contact_id is not null and currency = ${shop.currency} and status in (${sql.join(COUNTED.map((s) => sql`${s}`), sql`, `)})
          order by contact_id, placed_at`)
      ).rows
    : [];

  const people = new Map<string, { at: number[]; cents: number }>();
  for (const r of rows) {
    const p = people.get(r.contact_id) ?? { at: [], cents: 0 };
    p.at.push(new Date(r.placed_at).getTime());
    p.cents += Number(r.total_cents);
    people.set(r.contact_id, p);
  }
  const gapsOf = (at: number[]) => at.slice(1).map((t, i) => (t - at[i]) / DAY);
  const all = [...people.values()].flatMap((p) => gapsOf(p.at)).sort((a, b) => a - b);
  const typical = Math.max(1, all.length >= MIN_GAPS ? median(all) : FALLBACK_GAP);
  const repeat = Math.max(0.1, people.size ? [...people.values()].filter((p) => p.at.length > 1).length / people.size : 0);

  // What the fifth who spent most spent at least.
  const spent = [...people.values()].map((p) => p.cents).sort((a, b) => a - b);
  const topSpend = spent[spent.length - Math.max(1, Math.floor(spent.length / 5))] ?? 0;

  const out: (typeof predictions.$inferInsert)[] = [];
  for (const [contactId, p] of people) {
    const gaps = gapsOf(p.at);
    // Few orders say little: the person's own rhythm is pulled toward the shop's typical one.
    const gapDays = Math.max(1, (gaps.reduce((a, b) => a + b, 0) + typical) / (gaps.length + 1));
    const last = p.at[p.at.length - 1];
    const risk = riskOf(Math.max(0, (now.getTime() - last) / DAY), gapDays);
    const avg = p.cents / p.at.length;
    const expected = avg * (365 / gapDays) * COMES_BACK[risk] * (p.at.length === 1 ? repeat : 1);
    out.push({ contactId, orders: p.at.length, avgOrderCents: Math.round(avg), gapDays, lastOrderAt: new Date(last), nextOrderAt: new Date(last + gapDays * DAY), risk, customerGroup: groupOf({ risk, orders: p.at.length, cents: p.cents }, topSpend), expectedCents: Math.round(expected), computedAt: now });
  }

  // Replaced whole, inside one transaction: people whose orders went away (refunded, deleted, shop changed) lose theirs,
  // and readers keep seeing the old set until the new one is complete.
  await db.transaction(async (tx) => {
    await tx.delete(predictions);
    for (let i = 0; i < out.length; i += 500) await tx.insert(predictions).values(out.slice(i, i + 500));
  });
  return out.length;
}

export async function getPrediction(contactId: string): Promise<Prediction | null> {
  if (!/^[0-9a-f-]{36}$/i.test(contactId)) return null;
  const [p] = await db.select().from(predictions).where(eq(predictions.contactId, contactId));
  if (!p) return null;
  const shop = await getShop();
  return { orders: p.orders, avgOrderCents: p.avgOrderCents, gapDays: p.gapDays, lastOrderAt: p.lastOrderAt, nextOrderAt: p.nextOrderAt, risk: p.risk as Risk, group: p.customerGroup as CustomerGroup | null, expectedCents: p.expectedCents, currency: shop?.currency ?? "EUR" };
}

export async function predictionCounts(): Promise<Record<Risk, number>> {
  const r = await db.execute<{ risk: Risk; n: number }>(sql`select risk, count(*)::int as n from predictions group by risk`);
  const out: Record<Risk, number> = { low: 0, medium: 0, high: 0 };
  for (const x of r.rows) if (x.risk in out) out[x.risk] = x.n;
  return out;
}

/** How many people are in each customer group, and what they spent in all. */
export async function groupCounts(): Promise<Record<CustomerGroup, { people: number; spentCents: number }>> {
  const r = await db.execute<{ g: CustomerGroup; n: number; spent: string }>(sql`select customer_group as g, count(*)::int as n, sum(orders * avg_order_cents) as spent from predictions where customer_group is not null group by 1`);
  const of = (g: CustomerGroup) => r.rows.find((x) => x.g === g);
  return Object.fromEntries(CUSTOMER_GROUPS.map((g) => [g, { people: of(g)?.n ?? 0, spentCents: Number(of(g)?.spent ?? 0) }])) as Record<CustomerGroup, { people: number; spentCents: number }>;
}

export type TopPrediction = { contactId: string; name: string; email: string; expectedCents: number; risk: Risk; nextOrderAt: Date; currency: string };

/** The contacts expected to spend most in the next 12 months. */
export async function topPredictions(limit = 5): Promise<TopPrediction[]> {
  const [rows, shop] = await Promise.all([
    db
      .select({ contactId: predictions.contactId, expectedCents: predictions.expectedCents, risk: predictions.risk, nextOrderAt: predictions.nextOrderAt, email: contacts.email, firstName: contacts.firstName, lastName: contacts.lastName })
      .from(predictions)
      .innerJoin(contacts, eq(contacts.id, predictions.contactId))
      .orderBy(desc(predictions.expectedCents), contacts.email)
      .limit(limit),
    getShop(),
  ]);
  return rows.map((r) => ({
    contactId: r.contactId,
    name: [r.firstName, r.lastName].filter(Boolean).join(" ") || r.email,
    email: r.email,
    expectedCents: r.expectedCents,
    risk: r.risk as Risk,
    nextOrderAt: r.nextOrderAt,
    currency: shop?.currency ?? "EUR",
  }));
}
