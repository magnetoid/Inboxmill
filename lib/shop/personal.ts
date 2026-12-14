// Which products one person should see: their cart, what they looked at, and what people like them buy.
import { sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import type { OnlyProducts, ProductSource } from "@/lib/email/blocks";
import type { OrderShown } from "@/lib/email/order";
import { formatFor } from "@/lib/format";
import { money } from "@/lib/money";
import type { Locale } from "@/lib/i18n/locales";
import { getShop } from "./connection";
import { COUNTED } from "./link";
import { reviewUrl } from "@/lib/reviews/link";
import { baseUrl } from "@/lib/workspace/context";

export type Shown = { id: string; externalId: string; name: string; price: string; image: string | null; url: string };
/** Whose email it is. `entryKey` is what brought them into the flow, "" outside flows. */
export type Who = { contactId: string; entryKey: string };

export const CART_DAYS = 7;
export const VIEWED_DAYS = 30;
const BEST_DAYS = 90;
const BOUGHT_DAYS = 365;
const PAIRS_KEPT = 20;

const counted = sql.join(COUNTED.map((s) => sql`${s}`), sql`, `);
const at = (now: Date) => sql`${now.toISOString()}::timestamptz`;
const days = (n: number) => sql`make_interval(days => ${n})`;
/** Something a person can buy today. */
const sellable = sql`p.status = 'publish' and p.url is not null and p.in_stock is distinct from false`;

/** Of the kind the owner asked for. */
const fits = (o: OnlyProducts = {}) =>
  sql.join(
    [
      sellable,
      ...(o.category ? [sql`exists (select 1 from jsonb_array_elements_text(p.categories) k where lower(k) = lower(${o.category}))`] : []),
      ...(o.min !== undefined ? [sql`p.price_cents >= ${Math.round(o.min * 100)}`] : []),
      ...(o.max !== undefined ? [sql`p.price_cents <= ${Math.round(o.max * 100)}`] : []),
      ...(o.sale ? [sql`p.price_before_cents > p.price_cents`] : []),
    ],
    sql` and `,
  );
const keyOf = (o: OnlyProducts = {}) => JSON.stringify([o.category?.toLowerCase(), o.min, o.max, o.sale]);

export const bare = (u: SQL) => sql`rtrim(split_part(split_part(${u}, '#', 1), '?', 1), '/')`;
/**
 * The shop's product behind something the site script reported (`product` is its jsonb). Pages name a product by SKU, by the shop's id
 * or only by address, so the address decides first, then the name: an id of one product can be the SKU of another.
 */
export const isProduct = (product: SQL) => sql`(p.external_id = ${product} ->> 'id' or p.sku = ${product} ->> 'id' or ${bare(sql`p.url`)} = ${bare(sql`${product} ->> 'url'`)})`;
export const productOf = (product: SQL) => sql`
  (select p.* from products p
   where ${isProduct(product)}
   order by (${bare(sql`p.url`)} = ${bare(sql`${product} ->> 'url'`)}) desc nulls last, (lower(p.name) = lower(${product} ->> 'name')) desc nulls last, (p.external_id = ${product} ->> 'id') desc nulls last, p.id
   limit 1)`;

/**
 * True when everything the person put in the cart since then was taken out again. Compared as the site named the products, so a cart
 * with something the shop's product list does not know still counts as a cart.
 */
export const cartEmptied = (contact: SQL, since: SQL) => sql`(
  exists (select 1 from site_events t where t.contact_id = ${contact} and t.kind = 'remove_from_cart' and t.created_at > ${since})
  and not exists (
    select 1 from (
      select distinct on (coalesce(t.product ->> 'id', t.product ->> 'url', t.id::text)) t.kind from site_events t
      where t.contact_id = ${contact} and t.kind in ('add_to_cart', 'remove_from_cart') and t.created_at > ${since}
      order by coalesce(t.product ->> 'id', t.product ->> 'url', t.id::text), t.created_at desc) last
    where last.kind = 'add_to_cart'))`;

/** What a person did lately, each product once with the last thing that happened to it. One person can look at a page a hundred times. */
const latestEvents = (who: SQL, kinds: SQL, since: SQL, now: Date, and = sql`true`) => sql`
  (select * from (
    select distinct on (coalesce(e.product ->> 'id', ''), coalesce(e.product ->> 'url', '')) e.kind, e.product, e.contact_id, e.created_at from site_events e
    where ${who} and e.kind in (${kinds}) and e.product is not null and e.created_at > ${since} and e.created_at <= ${at(now)} and ${and}
    order by coalesce(e.product ->> 'id', ''), coalesce(e.product ->> 'url', ''), e.created_at desc) x
   order by created_at desc limit 60)`;

type Row = { id: string; external_id: string; name: string; price_cents: string | null; image: string | null; url: string };
type OrderRow = { id: string; status: string; stage: string | null; number: string; total_cents: string; refunded_cents: string | null; currency: string; placed_at: string; items: { productId: string; name: string; quantity: number; totalCents?: number }[]; tracking: { number?: string; url?: string; carrier?: string } | null };
const COLUMNS = sql`p.id, p.external_id, p.name, p.price_cents, p.image, p.url`;

/** What a place on the shop's pages can show. */
export const SITE_SOURCES = ["for_you", "viewed", "best_sellers", "newest"] as const;
export type SiteSource = (typeof SITE_SOURCES)[number];
const of = (contactId: string) => sql`e.contact_id = ${contactId}`;

/** Looks products and orders up for people, one run at a time: what is the same for everyone is read once. `locale`: the customer language, for prices. */
export function productFinder(now: Date = new Date(), locale: Locale = "en") {
  let currency: Promise<string> | null = null;
  const shared = new Map<string, Promise<Shown[]>>();
  const show = async (query: SQL): Promise<Shown[]> => {
    const { rows } = await db.execute<Row>(query);
    currency ??= getShop().then((s) => s?.currency ?? "EUR");
    const cur = await currency.catch((e) => {
      currency = null;
      throw e;
    });
    return rows.map((r) => ({ id: r.id, externalId: r.external_id, name: r.name, price: r.price_cents === null ? "" : money(Number(r.price_cents), cur, locale), image: r.image, url: r.url }));
  };
  const once = (key: string, query: SQL) => {
    const known = shared.get(key);
    if (known) return known;
    const made = show(query);
    shared.set(key, made);
    // A hiccup of the database is not remembered: the next person's email asks again.
    made.catch(() => shared.delete(key));
    return made;
  };

  const bestSellers = (o?: OnlyProducts) =>
    once(
      `best ${keyOf(o)}`,
      sql`select ${COLUMNS} from products p
          join (select i ->> 'productId' as pid, sum((i ->> 'quantity')::int) as sold from orders o, jsonb_array_elements(o.items) i
                where o.status in (${counted}) and o.placed_at > ${at(now)} - ${days(BEST_DAYS)} group by 1) s on s.pid = p.external_id
          where ${fits(o)} order by s.sold desc, p.name limit 100`,
    );
  const newest = (o?: OnlyProducts) => once(`new ${keyOf(o)}`, sql`select ${COLUMNS} from products p where ${fits(o)} order by p.created_at desc, length(p.external_id) desc, p.external_id desc limit 100`);

  const bought = async (contactId: string): Promise<Set<string>> => {
    const r = await db.execute<{ pid: string }>(sql`select distinct i ->> 'productId' as pid from orders o, jsonb_array_elements(o.items) i where o.contact_id = ${contactId} and o.status in (${counted})`);
    return new Set(r.rows.map((x) => x.pid));
  };
  /** In the cart now: added lately, not taken out again, and no order since. */
  const cart = (contactId: string) =>
    show(sql`
      with seen as (
        select distinct on (p.id) ${COLUMNS}, e.kind, e.created_at as at
        from ${latestEvents(of(contactId), sql`'add_to_cart', 'remove_from_cart'`, sql`${at(now)} - ${days(CART_DAYS)}`, now, sql`not exists (select 1 from orders o where o.contact_id = e.contact_id and o.status in (${counted}) and o.placed_at >= e.created_at)`)} e
        join lateral ${productOf(sql`e.product`)} p on true
        where ${sellable}
        order by p.id, e.created_at desc)
      select id, external_id, name, price_cents, image, url from seen where kind = 'add_to_cart' order by at desc limit 20`);
  const viewed = (who: SQL, o?: OnlyProducts) =>
    show(sql`
      with seen as (
        select distinct on (p.id) ${COLUMNS}, e.created_at as at
        from ${latestEvents(who, sql`'product_view'`, sql`${at(now)} - ${days(VIEWED_DAYS)}`, now)} e
        join lateral ${productOf(sql`e.product`)} p on true
        where ${fits(o)}
        order by p.id, e.created_at desc)
      select id, external_id, name, price_cents, image, url from seen order by at desc limit 20`);
  /** On their wish list, newest first. */
  const wished = (contactId: string, o?: OnlyProducts) => show(sql`select ${COLUMNS} from wishlist_items w join products p on p.id = w.product_id where w.contact_id = ${contactId} and ${fits(o)} order by w.created_at desc, w.id limit 100`);
  /** Bought by the same people as what this person bought, looked at or put in the cart. */
  const paired = (contactId: string, o?: OnlyProducts) =>
    show(sql`
      with mine as (
        select i ->> 'productId' as pid from orders o, jsonb_array_elements(o.items) i
          where o.contact_id = ${contactId} and o.status in (${counted}) and o.placed_at > ${at(now)} - ${days(BOUGHT_DAYS)}
        union
        select p.external_id from ${latestEvents(of(contactId), sql`'product_view', 'add_to_cart'`, sql`${at(now)} - ${days(VIEWED_DAYS)}`, now)} e join lateral ${productOf(sql`e.product`)} p on true)
      select ${COLUMNS} from products p
      join (select other, sum(people) as score from product_pairs where product in (select pid from mine) group by other) s on s.other = p.external_id
      where ${fits(o)} order by s.score desc, p.name limit 100`);

  /** The same for a browser nobody knows: from what it looked at, and the product of the page it is on. */
  const pairedFor = (visitorId: string | null, about: string | null) =>
    show(sql`
      with mine as (
        select p.external_id as pid from products p where p.id = ${about}::uuid
        union
        select p.external_id from ${latestEvents(sql`e.visitor_id = ${visitorId}::uuid`, sql`'product_view', 'add_to_cart'`, sql`${at(now)} - ${days(VIEWED_DAYS)}`, now)} e join lateral ${productOf(sql`e.product`)} p on true)
      select ${COLUMNS} from products p
      join (select other, sum(people) as score from product_pairs where product in (select pid from mine) group by other) s on s.other = p.external_id
      where ${sellable} order by s.score desc, p.name limit 100`);

  /** The product a flow is about. Outside such a flow: the first in the cart, else the last one looked at. */
  async function subject(who: Who): Promise<Shown | null> {
    const [kind, id] = who.entryKey.split(":");
    if (kind === "stock" && id) return (await show(sql`select ${COLUMNS} from stock_alerts a join products p on p.id = a.product_id where a.id = ${id} and a.contact_id = ${who.contactId} and ${sellable}`))[0] ?? null;
    if ((kind === "price" || kind === "refill") && id) return (await show(sql`select ${COLUMNS} from products p where p.id = ${id} and ${sellable}`))[0] ?? null;
    if ((kind === "wish" || kind === "wishlow") && id) return (await show(sql`select ${COLUMNS} from wishlist_items w join products p on p.id = w.product_id where w.id = ${id} and w.contact_id = ${who.contactId} and ${sellable}`))[0] ?? null;
    if (kind === "browse") return (await viewed(of(who.contactId)))[0] ?? null;
    return (await cart(who.contactId))[0] ?? (kind === "cart" ? null : ((await viewed(of(who.contactId)))[0] ?? null));
  }

  let last: { key: string; order: Promise<OrderShown | null> } | null = null;
  /** The order a flow is about. Outside such a flow: the person's last paid one. Null when the shop removed it. */
  function order(who: Who): Promise<OrderShown | null> {
    const key = `${who.contactId} ${who.entryKey}`;
    // An email asks for it a few times in a row: for its words, its items and its button.
    if (last?.key !== key) last = { key, order: readOrder(who) };
    last.order.catch(() => (last = null));
    return last.order;
  }
  async function readOrder(who: Who): Promise<OrderShown | null> {
    const [kind, id, what, part] = who.entryKey.split(":");
    const { rows } = await db.execute<OrderRow>(
      kind === "order" && id
        ? sql`select * from orders o where o.id = ${id}::uuid and o.contact_id = ${who.contactId}`
        : sql`select * from orders o where o.contact_id = ${who.contactId} and o.status in (${counted}) order by o.placed_at desc limit 1`,
    );
    // A refund flow is about the money given back this time, not all of it.
    return (await present(rows, who.contactId, what === "refunded" ? Number(part) : undefined))[0] ?? null;
  }
  /** The last orders, for the customer page. What was never really ordered is left out. */
  const orders = async (contactId: string, limit: number) =>
    present((await db.execute<OrderRow>(sql`select * from orders o where o.contact_id = ${contactId} and o.status not in ('trash', 'failed', 'checkout-draft', 'auto-draft') order by o.placed_at desc, o.id limit ${limit}`)).rows, contactId);

  async function present(rows: OrderRow[], contactId: string, refunded?: number): Promise<(OrderShown & { id: string; status: string; stage: string | null })[]> {
    const all = [...new Set(rows.flatMap((o) => o.items.map((i) => i.productId)).filter(Boolean))];
    const products = all.length ? (await db.execute<{ external_id: string; name: string; image: string | null; url: string | null; reviewed: boolean }>(sql`select p.external_id, p.name, p.image, p.url, exists (select 1 from reviews r where r.contact_id = ${contactId} and r.product = p.external_id) as reviewed from products p where p.external_id in (${sql.join(all.map((i) => sql`${i}`), sql`, `)})`)).rows : [];
    const base = await baseUrl();
    return rows.map((o) => shape(o, products, base, contactId, refunded));
  }
  function shape(o: OrderRow, products: { external_id: string; name: string; image: string | null; url: string | null; reviewed: boolean }[], base: string, contactId: string, refunded?: number) {
    const ids = [...new Set(o.items.map((i) => i.productId).filter(Boolean))];
    const known = products;
    const say = (c: number) => money(c, o.currency, locale);
    const back = refunded ?? Number(o.refunded_cents ?? 0);
    const toReview = (COUNTED as readonly string[]).includes(o.status) ? ids.flatMap((i) => known.filter((p) => p.external_id === i && !p.reviewed)) : [];
    return {
      id: o.id,
      status: o.status,
      stage: o.stage,
      number: o.number,
      total: say(Number(o.total_cents)),
      date: formatFor(locale).date(new Date(o.placed_at), { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }),
      refund: back > 0 ? say(back) : "",
      trackingNumber: o.tracking?.number ?? "",
      trackingUrl: o.tracking?.url ?? "",
      carrier: o.tracking?.carrier ?? "",
      reviewUrl: toReview.length ? reviewUrl(base, o.id, contactId) : "",
      toReview: toReview.map((p) => ({ product: p.external_id, name: p.name, ...(p.image ? { image: p.image } : {}) })),
      lines: o.items.map((i) => {
        const p = known.find((x) => x.external_id === i.productId);
        return { name: i.name, quantity: i.quantity, price: i.totalCents === undefined ? "" : say(i.totalCents), ...(p?.image ? { image: p.image } : {}), ...(p?.url ? { url: p.url } : {}) };
      }),
    };
  }

  return {
    subject,
    order,
    orders,
    /** Up to `max` products for one person, leaving out the ones in `skip` (already in this email). */
    async find(source: ProductSource, who: Who, max: number, skip: ReadonlySet<string> = new Set(), only?: OnlyProducts): Promise<Shown[]> {
      const out: Shown[] = [];
      const have = new Set(skip);
      const take = (list: Shown[], not?: Set<string>) => {
        for (const p of list) {
          if (out.length >= max) return;
          if (have.has(p.id) || not?.has(p.externalId)) continue;
          have.add(p.id);
          out.push(p);
        }
      };
      if (source === "subject") {
        const p = await subject(who);
        // What the email is about is shown even if another block has it too.
        return p ? [p] : [];
      }
      if (source === "cart") take(await cart(who.contactId));
      else if (source === "viewed") take(await viewed(of(who.contactId), only));
      else if (source === "wishlist") take(await wished(who.contactId, only));
      else {
        const mine = await bought(who.contactId);
        if (source === "for_you") take(await paired(who.contactId, only), mine);
        if (source !== "newest") take(await bestSellers(only), mine);
        if (source !== "best_sellers") take(await newest(only), mine);
      }
      return out;
    },
    /** What to show on the shop's own pages. `about`: the product of the page, which is never shown to itself. */
    async onSite(source: SiteSource, who: { contactId: string | null; visitorId: string | null; about: string | null }, max: number, skip: ReadonlySet<string> = new Set()): Promise<Shown[]> {
      const not = new Set([...skip, ...(who.about ? [who.about] : [])]);
      if (who.contactId) return this.find(source, { contactId: who.contactId, entryKey: "" }, max, not);
      const lists = source === "viewed" ? [who.visitorId ? await viewed(sql`e.visitor_id = ${who.visitorId}::uuid`) : []] : source === "newest" ? [await newest()] : [...(source === "for_you" ? [await pairedFor(who.visitorId, who.about)] : []), await bestSellers(), ...(source === "for_you" ? [await newest()] : [])];
      return lists.flat().filter((p, i, l) => !not.has(p.id) && l.findIndex((x) => x.id === p.id) === i).slice(0, max);
    },
    /** These products, in this order. Leaves out what cannot be bought today. */
    async named(ids: string[]): Promise<Shown[]> {
      if (!ids.length) return [];
      const found = await show(sql`select ${COLUMNS} from products p where p.id in (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)}) and ${sellable}`);
      return ids.flatMap((i) => found.filter((p) => p.id === i));
    },
    /** Real products for previews and tests, where there is no person. */
    async sample(max: number, skip: ReadonlySet<string> = new Set(), only?: OnlyProducts): Promise<Shown[]> {
      const all = [...(await bestSellers(only)), ...(await newest(only))].filter((p, i, l) => !skip.has(p.id) && l.findIndex((x) => x.id === p.id) === i);
      return all.slice(0, max);
    },
  };
}
export type ProductFinder = ReturnType<typeof productFinder>;

/** Counts again which products the same people bought, from a year of paid orders. Returns how many pairs are kept. */
export async function computeProductPairs(): Promise<number> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`delete from product_pairs`);
    const r = await tx.execute(sql`
      with owned as (
        select distinct coalesce(o.contact_id::text, o.email) as who, i ->> 'productId' as pid from orders o, jsonb_array_elements(o.items) i
        where o.status in (${counted}) and o.placed_at > now() - ${days(BOUGHT_DAYS)} and coalesce(i ->> 'productId', '') <> '' and coalesce(o.contact_id::text, o.email) is not null),
      -- Someone who bought half the shop says nothing about what goes together.
      people as (select who from owned group by who having count(*) between 2 and 50),
      pairs as (
        select a.pid as product, b.pid as other, count(*)::int as people from owned a join owned b on b.who = a.who and b.pid <> a.pid
        where a.who in (select who from people) group by 1, 2 having count(*) >= 2),
      ranked as (select *, row_number() over (partition by product order by people desc, other) as rn from pairs)
      insert into product_pairs (product, other, people) select product, other, people from ranked where rn <= ${PAIRS_KEPT}`);
    return r.rowCount ?? 0;
  });
}

/** The shop's product a visitor's page named, or null. */
export async function matchProduct(product: { id?: string; name?: string; url?: string } | null): Promise<string | null> {
  if (!product || (!product.id && !product.url)) return null;
  const { rows } = await db.execute<{ id: string }>(sql`select p.id from ${productOf(sql`${JSON.stringify(product)}::jsonb`)} p`);
  return rows[0]?.id ?? null;
}
