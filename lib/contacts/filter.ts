import { count, inArray, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { contacts, savedFilters } from "@/db/schema";

import { COUNTED } from "@/lib/shop/link";
import { isGroup, type Condition, type Filter, type Where } from "./filter-types";
import { parseFilter } from "./filter-schema";
export type { Condition, Filter } from "./filter-types";
export { emptyFilter } from "./filter-types";
export { parseFilter, parseFrozenFilter } from "./filter-schema";

const BUILT_IN: Record<string, SQL> = {
  email: sql`${contacts.email}`,
  firstname: sql`${contacts.firstName}`,
  first_name: sql`${contacts.firstName}`,
  lastname: sql`${contacts.lastName}`,
  last_name: sql`${contacts.lastName}`,
};

const fieldExpr = (name: string): SQL => BUILT_IN[name.toLowerCase()] ?? sql`(${contacts.fields} ->> ${name})`;
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

const COUNTED_ORDER = sql`o.status in (${sql.join(COUNTED.map((s) => sql`${s}`), sql`, `)})`;
const since = (column: SQL, days?: number) => (days ? sql`and ${column} > now() - make_interval(days => ${days})` : sql``);
const compare = (op: "at_least" | "at_most" | "exactly", n: number) => (op === "at_least" ? sql`>= ${n}` : op === "at_most" ? sql`<= ${n}` : sql`= ${n}`);

const SHOP_CURRENCY = sql`coalesce((select currency from shops limit 1), o.currency)`;
const same = (a: SQL, b: string) => sql`lower(coalesce(${a}, '')) = lower(${b})`;

/** Compares as numbers what is written as a number; false for anything else. */
const asNumber = (value: SQL, op: ">=" | "<=" | "=", n: string) => sql`case when (${value}) ~ '^-?[0-9]{1,15}(\\.[0-9]+)?$' then (${value})::numeric ${sql.raw(op)} ${n}::numeric else false end`;
/** The same words, or the same number: an order of 20.00 is one of 20. */
const equals = (value: SQL, w: string) => (/^-?\d{1,15}(\.\d+)?$/.test(w) ? sql`(${same(value, w)} or ${asNumber(value, "=", w)})` : same(value, w));

/** Does a property of what happened fit? A value that is no number fits no comparison of numbers, and breaks none. */
function fits(value: SQL, w: Where): SQL {
  switch (w.op) {
    case "is":
      return equals(value, w.value);
    case "is_not":
      return sql`not ${equals(value, w.value)}`;
    case "contains":
      return sql`coalesce(${value}, '') ilike ${`%${escapeLike(w.value)}%`}`;
    default:
      return asNumber(value, w.op === "at_least" ? ">=" : "<=", w.value);
  }
}

/** How many times a contact did something. An email counts once, however often it was opened. */
function didSql(c: Extract<Condition, { type: "did" }>): SQL {
  const where = c.where ?? [];
  const all = (of: (w: Where) => SQL) => (where.length ? sql` and ${sql.join(where.map(of), sql` and `)}` : sql``);
  const times = (n: SQL) => sql`${n} ${compare(c.op, c.count)}`;
  if (c.what === "order") {
    const test = (w: Where) => {
      if (w.property === "total") return sql`(o.currency = ${SHOP_CURRENCY} and ${fits(sql`(o.total_cents / 100.0)::text`, w)})`;
      if (w.property !== "product") return fits(w.property === "country" ? sql`o.country` : sql`o.city`, w);
      // "Is not" means none of its products is that one.
      const some = (x: Where) => sql`exists (select 1 from jsonb_array_elements(o.items) i where ${fits(sql`i ->> 'name'`, x)})`;
      return w.op === "is_not" ? sql`not ${some({ ...w, op: "is" })}` : some(w);
    };
    return times(sql`(select count(*) from orders o where o.contact_id = ${contacts.id} and ${COUNTED_ORDER}${all(test)} ${since(sql`o.placed_at`, c.days)})`);
  }
  if (c.what === "review") return times(sql`(select count(*) from reviews rv where rv.contact_id = ${contacts.id}${all((w) => fits(w.property === "rating" ? sql`rv.rating::text` : sql`rv.product_name`, w))} ${since(sql`rv.written_at`, c.days)})`);
  if (c.what === "wishlist") return times(sql`(select count(*) from wishlist_items wl join products p on p.id = wl.product_id where wl.contact_id = ${contacts.id}${all((w) => fits(sql`p.name`, w))} ${since(sql`wl.created_at`, c.days)})`);
  if (c.what === "email_sent" || c.what === "email_open" || c.what === "email_click") {
    const test = (w: Where) => fits(w.property === "campaign" ? sql`(select name from campaigns where id = s.campaign_id)` : sql`(select url from links where id = e.link_id)`, w);
    if (c.what === "email_sent") return times(sql`(select count(*) from sends s where s.contact_id = ${contacts.id} and s.status = 'sent' and s.phone is null${all(test)} ${since(sql`s.sent_at`, c.days)})`);
    // A click proves the email was opened, even when the open itself was not seen.
    const kinds = c.what === "email_click" ? sql`'click'` : sql`'open', 'click'`;
    return times(sql`(select count(distinct s.id) from sends s join events e on e.send_id = s.id where s.contact_id = ${contacts.id} and e.kind in (${kinds})${all(test)} ${since(sql`e.created_at`, c.days)})`);
  }
  if (c.what === "custom")
    return times(sql`(select count(*) from custom_events ce where (ce.contact_id = ${contacts.id} or (ce.contact_id is null and ce.email = ${contacts.email})) and lower(ce.name) = lower(${c.name ?? ""})${all((w) => fits(sql`ce.properties ->> ${w.property}`, w))} ${since(sql`ce.occurred_at`, c.days)})`);
  const column = (p: string) => (p === "url" ? sql`se.url` : p === "title" ? sql`se.title` : p === "price" ? sql`se.product ->> 'price'` : sql`se.product ->> 'name'`);
  return times(sql`(select count(*) from site_events se where se.contact_id = ${contacts.id} and se.kind = ${c.what}${all((w) => fits(column(w.property), w))} ${since(sql`se.created_at`, c.days)})`);
}

/** Conditions about what a contact did: orders, visits, email activity. Every value reaches the database as a parameter. */
function activitySql(c: Exclude<Condition, { type: "field" } | { type: "tag" }>): SQL {
  const not = (has: boolean, exists: SQL) => (has ? exists : sql`not ${exists}`);
  switch (c.type) {
    case "orders":
      return sql`(select count(*) from orders o where o.contact_id = ${contacts.id} and ${COUNTED_ORDER} ${since(sql`o.placed_at`, c.days)}) ${compare(c.op, c.count)}`;
    case "spent":
      // Only the shop's own currency adds up.
      return sql`(select coalesce(sum(o.total_cents), 0) from orders o where o.contact_id = ${contacts.id} and ${COUNTED_ORDER} and o.currency = coalesce((select currency from shops limit 1), o.currency) ${since(sql`o.placed_at`, c.days)}) ${compare(c.op, Math.round(c.amount * 100))}`;
    case "bought":
      return not(c.op === "has", sql`exists (select 1 from orders o, jsonb_array_elements(o.items) i where o.contact_id = ${contacts.id} and ${COUNTED_ORDER} and i ->> 'productId' = ${c.product} ${since(sql`o.placed_at`, c.days)})`);
    case "visited":
      return not(c.op === "has", sql`exists (select 1 from site_events se where se.contact_id = ${contacts.id} ${since(sql`se.created_at`, c.days)})`);
    case "viewed_product":
      return not(c.op === "has", sql`exists (select 1 from site_events se where se.contact_id = ${contacts.id} and se.kind = 'product_view' and se.product ->> 'name' ilike ${`%${escapeLike(c.text)}%`} ${since(sql`se.created_at`, c.days)})`);
    case "email": {
      const did = (kinds: SQL) => sql`exists (select 1 from events e join sends s on s.id = e.send_id where s.contact_id = ${contacts.id} and e.kind in (${kinds}) ${since(sql`e.created_at`, c.days)})`;
      // A click proves the email was opened, even when the open itself was not seen.
      return c.op === "clicked" ? did(sql`'click'`) : not(c.op === "opened", did(sql`'open', 'click'`));
    }
    case "churn_risk":
      return sql`exists (select 1 from predictions p where p.contact_id = ${contacts.id} and p.risk = ${c.risk})`;
    case "customer_group":
      return sql`exists (select 1 from predictions p where p.contact_id = ${contacts.id} and p.customer_group = ${c.group})`;
    case "next_order":
      return sql`exists (select 1 from predictions p where p.contact_id = ${contacts.id} and p.next_order_at <= now() + make_interval(days => ${c.days}))`;
    case "expected_spend":
      return sql`exists (select 1 from predictions p where p.contact_id = ${contacts.id} and p.expected_cents >= ${Math.round(c.min * 100)})`;
    case "quiet":
      return c.op === "is" ? sql`${contacts.quietAt} is not null` : sql`${contacts.quietAt} is null`;
    case "did":
      return didSql(c);
    case "place": {
      const at = c.part === "country" ? sql`o.country` : sql`o.city`;
      const is = same(sql`(select ${at} from orders o where o.contact_id = ${contacts.id} and o.country is not null order by o.placed_at desc limit 1)`, c.value);
      return not(c.op === "is", is);
    }
    case "consent": {
      const yes = {
        email: sql`${contacts.status} = 'subscribed'`,
        sms: sql`(${contacts.phone} is not null and ${contacts.smsConsentAt} is not null)`,
        whatsapp: sql`(${contacts.phone} is not null and ${contacts.whatsappConsentAt} is not null)`,
        push: sql`exists (select 1 from push_subscriptions ps join visitors v on v.id = ps.visitor_id where v.contact_id = ${contacts.id})`,
      }[c.channel];
      return c.op === "has" ? yes : sql`not (${yes})`;
    }
    case "signup_form": {
      const form = (column: SQL) => (c.form ? sql`and ${column} = ${c.form}::uuid` : sql``);
      const did = sql`(exists (select 1 from site_events se where se.contact_id = ${contacts.id} and se.kind = 'form_submit' ${form(sql`se.form_id`)}) or exists (select 1 from form_signups fs where fs.contact_id = ${contacts.id} ${form(sql`fs.form_id`)}))`;
      return not(c.op === "has", did);
    }
    case "category":
      return not(c.op === "has", sql`exists (select 1 from orders o, jsonb_array_elements(o.items) i join products p on p.external_id = i ->> 'productId', jsonb_array_elements_text(p.categories) g where o.contact_id = ${contacts.id} and ${COUNTED_ORDER} and lower(g) = lower(${c.category}) ${since(sql`o.placed_at`, c.days)})`);
    case "average_order":
      return sql`(select avg(o.total_cents) from orders o where o.contact_id = ${contacts.id} and ${COUNTED_ORDER} and o.currency = ${SHOP_CURRENCY}) ${compare(c.op, Math.round(c.amount * 100))}`;
    case "engagement":
      return sql`${contacts.engagement} ${compare(c.op, c.score)}`;
    case "moved_group":
      return sql`exists (select 1 from group_moves g where g.contact_id = ${contacts.id} and g.to_group = ${c.to} and g.from_group is distinct from g.to_group ${c.from ? sql`and g.from_group = ${c.from}` : sql``} ${since(sql`g.at`, c.days)})`;
    case "segment":
      // A filter that is gone matches nobody, for "in" and for "not in": too few people is better than too many.
      if (!c.filter) return sql`false`;
      return c.op === "in" ? groupSql(c.filter) : sql`(${groupSql(c.filter)}) is not true`;
    case "added":
      return c.op === "within" ? sql`${contacts.createdAt} > now() - make_interval(days => ${c.days})` : sql`${contacts.createdAt} <= now() - make_interval(days => ${c.days})`;
  }
}

function conditionSql(c: Condition): SQL {
  if (c.type === "tag") {
    const exists = sql`exists (select 1 from contact_tags ct join tags t on t.id = ct.tag_id where ct.contact_id = ${contacts.id} and t.name = ${c.tag.trim().toLowerCase()})`;
    return c.op === "has" ? exists : sql`not ${exists}`;
  }
  if (c.type !== "field") return activitySql(c);
  const v = sql`coalesce(${fieldExpr(c.field)}, '')`;
  switch (c.op) {
    case "equals":
      return sql`lower(${v}) = lower(${c.value})`;
    case "not_equals":
      return sql`lower(${v}) <> lower(${c.value})`;
    case "contains":
      return sql`${v} ilike ${`%${escapeLike(c.value)}%`}`;
    case "is_set":
      return sql`${v} <> ''`;
    case "is_not_set":
      return sql`${v} = ''`;
  }
}

function groupSql(f: Filter): SQL {
  if (!f.conditions.length) return sql`true`;
  const parts = f.conditions.map((c) => ("conditions" in c ? groupSql(c) : conditionSql(c)));
  return sql`(${sql.join(parts, f.match === "all" ? sql` and ` : sql` or `)})`;
}

const MAX_HOPS = 5;
const segmentsIn = (f: Filter): Extract<Condition, { type: "segment" }>[] => f.conditions.flatMap((c) => (isGroup(c) ? segmentsIn(c) : c.type === "segment" ? [c] : []));
/** It leads to a filter that is gone, or to itself. Then nobody can tell who is in it, and nobody is, nor "not in" it. */
const broken = (f: Filter): boolean => segmentsIn(f).some((c) => !c.filter || broken(c.filter));
/** The ids of the saved filters a filter leads to at once (not through others). */
export const segmentIds = (f: Filter): string[] => [...new Set(segmentsIn(f).map((c) => c.segment))];

/**
 * The same filter with every segment it leads to written into it, as that segment is now, under its present name.
 * What was frozen before stays as it was. A segment that is gone, or that leads back to itself, becomes null.
 */
export async function freezeFilter(filter: Filter, path: string[] = []): Promise<Filter> {
  const open = [...new Set(segmentsIn(filter).filter((c) => c.filter === undefined).map((c) => c.segment))];
  if (!open.length) return filter;
  const rows = await db.select().from(savedFilters).where(inArray(savedFilters.id, open));
  const found = new Map<string, { name: string; filter: Filter }>();
  for (const r of rows) if (!path.includes(r.id) && path.length < MAX_HOPS) found.set(r.id, { name: r.name, filter: await freezeFilter(parseFilter(r.filter), [...path, r.id]) });
  const fill = (f: Filter): Filter => ({
    ...f,
    conditions: f.conditions.map((c) => {
      if (isGroup(c)) return fill(c);
      if (c.type !== "segment" || c.filter !== undefined) return c;
      const s = found.get(c.segment);
      return { ...c, name: rows.find((r) => r.id === c.segment)?.name ?? c.name, filter: s && !broken(s.filter) ? s.filter : null };
    }),
  });
  return fill(filter);
}

/** WHERE fragment on `contacts` for a filter. null means everyone. */
export async function filterToSql(filter: Filter | null): Promise<SQL> {
  return filter ? groupSql(await freezeFilter(filter)) : sql`true`;
}

/** Contacts that may be emailed: subscribed, not on the suppression list, and matching the filter. */
export async function recipientsWhere(filter: Filter | null): Promise<SQL> {
  const fits = await filterToSql(filter);
  return sql`${contacts.status} = 'subscribed' and not exists (select 1 from suppressions s where s.email = ${contacts.email}) and ${fits}`;
}

export async function countRecipients(filter: Filter | null): Promise<number> {
  const [r] = await db.select({ n: count() }).from(contacts).where(await recipientsWhere(filter));
  return r.n;
}
