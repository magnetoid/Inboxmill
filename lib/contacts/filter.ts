import { count, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { contacts } from "@/db/schema";

export type Condition =
  | { type: "field"; field: string; op: "equals" | "not_equals" | "contains"; value: string }
  | { type: "field"; field: string; op: "is_set" | "is_not_set" }
  | { type: "tag"; op: "has" | "has_not"; tag: string };
export type Filter = { version: 1; match: "all" | "any"; conditions: (Condition | Filter)[] };

const MAX_DEPTH = 3;

const conditionSchema = z.union([
  z.object({ type: z.literal("field"), field: z.string().trim().min(1).max(100), op: z.enum(["equals", "not_equals", "contains"]), value: z.string().max(500) }).strict(),
  z.object({ type: z.literal("field"), field: z.string().trim().min(1).max(100), op: z.enum(["is_set", "is_not_set"]) }).strict(),
  z.object({ type: z.literal("tag"), op: z.enum(["has", "has_not"]), tag: z.string().trim().min(1).max(100) }).strict(),
]);

const filterSchema: z.ZodType<Filter> = z.lazy(() =>
  z
    .object({
      version: z.literal(1),
      match: z.enum(["all", "any"]),
      conditions: z.array(z.union([conditionSchema, filterSchema])).max(50),
    })
    .strict(),
);

const depth = (f: Filter): number => 1 + Math.max(0, ...f.conditions.map((c) => ("conditions" in c ? depth(c) : 0)));

/** Validates unknown input as a Filter. Throws on a bad shape or nesting deeper than 3 groups. */
export function parseFilter(input: unknown): Filter {
  const f = filterSchema.parse(input);
  if (depth(f) > MAX_DEPTH) throw new Error(`Filters can nest at most ${MAX_DEPTH} groups deep.`);
  return f;
}

export const emptyFilter = (): Filter => ({ version: 1, match: "all", conditions: [] });

const BUILT_IN: Record<string, SQL> = {
  email: sql`${contacts.email}`,
  firstname: sql`${contacts.firstName}`,
  first_name: sql`${contacts.firstName}`,
  lastname: sql`${contacts.lastName}`,
  last_name: sql`${contacts.lastName}`,
};

const fieldExpr = (name: string): SQL => BUILT_IN[name.toLowerCase()] ?? sql`(${contacts.fields} ->> ${name})`;
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

function conditionSql(c: Condition): SQL {
  if (c.type === "tag") {
    const exists = sql`exists (select 1 from contact_tags ct join tags t on t.id = ct.tag_id where ct.contact_id = ${contacts.id} and t.name = ${c.tag.trim().toLowerCase()})`;
    return c.op === "has" ? exists : sql`not ${exists}`;
  }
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
