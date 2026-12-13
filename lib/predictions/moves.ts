// Who came from one customer group into another. Looked at once a night; predictions themselves keep only the present.
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { readSetting, writeSetting } from "@/lib/channels/settings";
import { getShop } from "@/lib/shop/connection";
import { CUSTOMER_GROUPS, type CustomerGroup } from "./groups";

/** Writes down whoever is in another group than at the last look. The very first look only notes where everyone is. Returns how many rows. */
export async function recordMoves(now: Date = new Date()): Promise<number> {
  // Without a shop nobody has a group. That is not people leaving.
  if (!(await getShop())) return 0;
  const first = !(await readSetting<{ since: string }>("group_moves"));
  const r = await db.execute(sql`
    insert into group_moves (contact_id, from_group, to_group, at)
    select coalesce(p.contact_id, l.contact_id), ${first ? sql`p.customer_group` : sql`l.to_group`}, p.customer_group, ${now.toISOString()}::timestamptz
    from (select contact_id, customer_group from predictions where customer_group is not null) p
      full join (select distinct on (contact_id) contact_id, to_group from group_moves order by contact_id, at desc) l on l.contact_id = p.contact_id
    where p.customer_group is distinct from l.to_group`);
  if (first) await writeSetting("group_moves", { since: now.toISOString() });
  return r.rowCount ?? 0;
}

export type Movement = {
  /** When Inboxmill began to look. Null: not yet. */
  since: string | null;
  in: Record<CustomerGroup, number>;
  out: Record<CustomerGroup, number>;
  /** The biggest first. `from` null: became a customer. `to` null: their orders went away. */
  moves: { from: CustomerGroup | null; to: CustomerGroup | null; people: number }[];
};

/** Where people are now against where they were `days` ago. What happened in between does not matter. */
export async function groupMovement(days = 30): Promise<Movement> {
  const start = sql`now() - make_interval(days => ${days})`;
  const r = await db.execute<{ f: CustomerGroup | null; t: CustomerGroup | null; n: number }>(sql`
    select f, t, count(*)::int as n from (
      select g.contact_id,
        case when bool_or(g.at <= ${start}) then (array_agg(g.to_group order by g.at desc) filter (where g.at <= ${start}))[1] else (array_agg(g.from_group order by g.at))[1] end as f,
        (array_agg(g.to_group order by g.at desc))[1] as t
      from group_moves g group by g.contact_id) x
    where f is distinct from t group by 1, 2 order by 3 desc, 1, 2`);
  const zero = () => Object.fromEntries(CUSTOMER_GROUPS.map((g) => [g, 0])) as Record<CustomerGroup, number>;
  const out: Movement = { since: (await readSetting<{ since: string }>("group_moves"))?.since ?? null, in: zero(), out: zero(), moves: [] };
  for (const { f, t, n } of r.rows) {
    if (t) out.in[t] += n;
    if (f) out.out[f] += n;
    out.moves.push({ from: f, to: t, people: n });
  }
  return out;
}
