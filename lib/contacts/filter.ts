import { count, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { contacts } from "@/db/schema";

import { COUNTED } from "@/lib/shop/link";
import type { Condition, Filter } from "./filter-types";
export type { Condition, Filter } from "./filter-types";
export { emptyFilter } from "./filter-types";
export { parseFilter } from "./filter-schema";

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

/** WHERE fragment on `contacts` for a filter. null means everyone. */
export function filterToSql(filter: Filter | null): SQL {
  return filter ? groupSql(filter) : sql`true`;
}

/** Contacts that may be emailed: subscribed, not on the suppression list, and matching the filter. */
export function recipientsWhere(filter: Filter | null): SQL {
  return sql`${contacts.status} = 'subscribed' and not exists (select 1 from suppressions s where s.email = ${contacts.email}) and ${filterToSql(filter)}`;
}

export async function countRecipients(filter: Filter | null): Promise<number> {
  const [r] = await db.select({ n: count() }).from(contacts).where(recipientsWhere(filter));
  return r.n;
}
