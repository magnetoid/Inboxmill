// What started a person's way through a flow: the order, the cart, the product or the event behind its entry key.
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { CART_DAYS, productFinder, productOf } from "@/lib/shop/personal";
import { COUNTED } from "@/lib/shop/link";
import type { About } from "./types";

type OrderRow = { number: string; status: string; total_cents: string; currency: string; placed_at: string; items: { productId: string; name: string; quantity: number; totalCents: number }[] };
export type Start = { products: string[]; /** In cents. */ value: number | null; order: OrderRow | null; event: { name: string; properties: Record<string, unknown> } | null };

export async function startedBy(run: { contactId: string; entryKey: string }, now: Date): Promise<Start> {
  const [kind, id] = run.entryKey.split(":");
  const none: Start = { products: [], value: null, order: null, event: null };
  if (kind === "order" && id) {
    const [o] = (await db.execute<OrderRow>(sql`select number, status, total_cents, currency, placed_at, items from orders where id = ${id}::uuid and contact_id = ${run.contactId}`)).rows;
    return o ? { ...none, products: o.items.map((i) => i.name), value: Number(o.total_cents), order: o } : none;
  }
  if (kind === "event" && id) {
    const [e] = (await db.execute<{ name: string; properties: Record<string, unknown> }>(sql`select name, properties from custom_events where id = ${id}::uuid`)).rows;
    return { ...none, event: e ?? null };
  }
  if (kind === "cart") {
    // As the site named the products, so one the shop's list does not know still counts. The list's own price comes first.
    const { rows } = await db.execute<{ name: string | null; cents: string | null }>(sql`
      select coalesce(p.name, x.product ->> 'name') as name, coalesce(p.price_cents, round((x.product ->> 'price')::numeric * 100)) as cents
      from (select distinct on (coalesce(e.product ->> 'id', e.product ->> 'url', e.id::text)) e.kind, e.product from site_events e
            where e.contact_id = ${run.contactId} and e.kind in ('add_to_cart', 'remove_from_cart') and e.product is not null
              and e.created_at > ${now.toISOString()}::timestamptz - make_interval(days => ${CART_DAYS})
              and not exists (select 1 from orders o where o.contact_id = e.contact_id and o.status in (${sql.join(COUNTED.map((s) => sql`${s}`), sql`, `)}) and o.placed_at >= e.created_at)
            order by coalesce(e.product ->> 'id', e.product ->> 'url', e.id::text), e.created_at desc) x
      left join lateral ${productOf(sql`x.product`)} p on true
      where x.kind = 'add_to_cart'`);
    return { ...none, products: rows.flatMap((r) => (r.name ? [r.name] : [])), value: rows.reduce((n, r) => n + Number(r.cents ?? 0), 0) };
  }
  const product = ["browse", "stock", "price", "refill", "wish", "wishlow"].includes(kind) ? await productFinder(now).subject(run) : null;
  return product ? { ...none, products: [product.name] } : none;
}

const number = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN);

export function aboutMatches(a: About, s: Start): boolean {
  if (a.what === "value") return s.value !== null && s.value >= Math.round(a.min * 100);
  const has = (text: string, part: string) => text.toLowerCase().includes(part.trim().toLowerCase());
  if (a.what === "product") return s.products.some((p) => has(p, a.text));
  const all = s.event?.properties ?? {};
  const key = Object.hasOwn(all, a.name) ? a.name : Object.keys(all).find((k) => k.toLowerCase() === a.name.toLowerCase());
  const v = key === undefined ? undefined : all[key];
  if (v === undefined || v === null) return false;
  if (a.op === "at_least") return number(v) >= number(a.value);
  const said = typeof v === "object" ? JSON.stringify(v) : String(v);
  return a.op === "is" ? said.trim().toLowerCase() === a.value.trim().toLowerCase() : has(said, a.value);
}
