// What filters can name in this shop, and whether the names and ids in one are real.
import { productCategories } from "@/lib/shop/products";
import { getShop } from "@/lib/shop/connection";
import { and, asc, desc, inArray, isNotNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { forms, orders, products, savedFilters } from "@/db/schema";
import { listFieldNames, listTagNames } from "./service";
import { isGroup, type Condition, type Filter } from "./filter-types";

export type FilterOptions = {
  tags: string[];
  fields: string[];
  categories: string[];
  /** The owner's own events, and the properties they came with. */
  events: { name: string; properties: string[] }[];
  forms: { id: string; name: string }[];
  segments: { id: string; name: string }[];
  /** Those orders went to, as two letters. */
  countries: string[];
  cities: string[];
  /** The last changed, by name. */
  products: { id: string; name: string }[];
  /** A shop is connected: conditions about orders and products are offered. */
  shop: boolean;
};

export async function filterOptions(opts: { products: number }): Promise<FilterOptions> {
  const [tags, fields, categories, events, formRows, segments, countries, cities, productRows, shop] = await Promise.all([
    listTagNames(),
    listFieldNames(),
    productCategories(),
    db.execute<{ name: string; properties: string[] | null }>(sql`
      select e.name, array_agg(distinct k.key) filter (where k.key is not null) as properties
      from (select name, properties, row_number() over (partition by name order by occurred_at desc) as nth from custom_events) e
        left join lateral jsonb_object_keys(case when jsonb_typeof(e.properties) = 'object' then e.properties else '{}'::jsonb end) k(key) on true
      where e.nth <= 50 group by 1 order by 1 limit 200`),
    db.select({ id: forms.id, name: forms.name }).from(forms).orderBy(asc(forms.name)),
    db.select({ id: savedFilters.id, name: savedFilters.name }).from(savedFilters).orderBy(asc(savedFilters.name)),
    db.selectDistinct({ c: orders.country }).from(orders).where(isNotNull(orders.country)).orderBy(orders.country),
    db.execute<{ c: string }>(sql`select city as c from ${orders} where city is not null group by 1 order by count(*) desc, 1 limit 200`),
    db.select({ id: products.externalId, name: products.name }).from(products).orderBy(desc(products.updatedAt)).limit(opts.products),
    getShop(),
  ]);
  return {
    tags,
    fields,
    categories,
    events: events.rows.map((r) => ({ name: r.name, properties: (r.properties ?? []).slice(0, 50) })),
    forms: formRows,
    segments,
    countries: countries.map((r) => r.c!),
    cities: cities.rows.map((r) => r.c),
    products: productRows.sort((a, b) => a.name.localeCompare(b.name)),
    shop: !!shop,
  };
}

const flat = (f: Filter): Condition[] => f.conditions.flatMap((c) => (isGroup(c) ? flat(c) : [c]));

/**
 * The filter with the present names of the forms, products and saved filters in it, and what in it does not exist.
 * A name somebody wrote next to an id is never believed: it is what the owner reads before saying yes.
 * `known` also wants every tag, category and event of the owner's own to be one in use: for a filter made from a sentence.
 */
export async function checkRefs(filter: Filter, known?: Pick<FilterOptions, "tags" | "categories" | "events">): Promise<{ filter: Filter; problems: string[] }> {
  const all = flat(filter);
  const ids = <K extends Condition["type"]>(type: K, of: (c: Extract<Condition, { type: K }>) => string | undefined) => [...new Set(all.filter((c): c is Extract<Condition, { type: K }> => c.type === type).map(of).filter((x): x is string => !!x))];
  const [segments, formIds, productIds] = [ids("segment", (c) => c.segment), ids("signup_form", (c) => c.form), ids("bought", (c) => c.product)];
  const [s, f, p] = await Promise.all([
    segments.length ? db.select({ id: savedFilters.id, name: savedFilters.name }).from(savedFilters).where(inArray(savedFilters.id, segments)) : [],
    formIds.length ? db.select({ id: forms.id, name: forms.name }).from(forms).where(inArray(forms.id, formIds)) : [],
    productIds.length ? db.select({ id: products.externalId, name: products.name }).from(products).where(and(inArray(products.externalId, productIds))) : [],
  ]);
  const name = new Map([...s, ...f, ...p].map((x) => [x.id, x.name]));
  const problems = new Set<string>();
  const has = (list: string[], x: string) => list.some((y) => y.toLowerCase() === x.trim().toLowerCase());
  const fix = (c: Condition): Condition => {
    if (c.type === "segment") {
      if (!name.has(c.segment.toLowerCase())) problems.add(`There is no saved filter with the id ${c.segment}.`);
      return { ...c, name: name.get(c.segment.toLowerCase()) ?? c.name };
    }
    if (c.type === "signup_form" && c.form) {
      if (!name.has(c.form.toLowerCase())) problems.add(`There is no form with the id ${c.form}.`);
      return { ...c, name: name.get(c.form.toLowerCase()) ?? c.form };
    }
    if (c.type === "bought") {
      if (known && !name.has(c.product)) problems.add(`There is no product with the id ${c.product}.`);
      return name.has(c.product) ? { ...c, name: name.get(c.product) } : c;
    }
    if (!known) return c;
    if (c.type === "tag" && !has(known.tags, c.tag)) problems.add(`There is no tag "${c.tag}".`);
    if (c.type === "category" && !has(known.categories, c.category)) problems.add(`There is no category "${c.category}".`);
    if (c.type === "did" && c.what === "custom" && !has(known.events.map((e) => e.name), c.name ?? "")) problems.add(`There is no event "${c.name}".`);
    return c;
  };
  const walk = (g: Filter): Filter => ({ ...g, conditions: g.conditions.map((c) => (isGroup(c) ? walk(c) : fix(c))) });
  return { filter: walk(filter), problems: [...problems] };
}
