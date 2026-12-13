// How much each person has to do with the shop lately, as one number from 0 to 100. Counted once a night.
import { sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { COUNTED } from "@/lib/shop/link";
import { readSetting, writeSetting } from "@/lib/channels/settings";

/** Points for each, and the most they can bring. Each thing counts once, by its latest time, and for half when that is over 30 days ago. */
const DAYS = 90;
const part = (points: number, most: number, rows: SQL) =>
  sql`select contact_id, least(${most}::numeric, sum(case when at > now() - interval '30 days' then ${points}::numeric else ${points}::numeric / 2 end)) as points from (${rows}) t group by 1`;

/** Returns how many people's score changed. */
export async function countEngagement(): Promise<number> {
  const recent = (column: SQL) => sql`${column} > now() - make_interval(days => ${DAYS})`;
  const emails = (kinds: SQL) => sql`select s.contact_id, s.id, max(e.created_at) as at from events e join sends s on s.id = e.send_id where s.contact_id is not null and e.kind in (${kinds}) and ${recent(sql`e.created_at`)} group by 1, 2`;
  const r = await db.execute(sql`
    with points as (
      ${part(4, 30, emails(sql`'open', 'click'`))}
      union all ${part(10, 30, emails(sql`'click'`))}
      union all ${part(5, 20, sql`select contact_id, created_at::date as day, max(created_at) as at from site_events where contact_id is not null and ${recent(sql`created_at`)} group by 1, 2`)}
      union all ${part(20, 20, sql`select contact_id, placed_at as at from orders where contact_id is not null and status in (${sql.join(COUNTED.map((s) => sql`${s}`), sql`, `)}) and ${recent(sql`placed_at`)}`)}
    ), scores as (select contact_id, round(sum(points))::int as score from points group by 1)
    update contacts c set engagement = n.score
    from (select x.id, coalesce(s.score, 0) as score from contacts x left join scores s on s.contact_id = x.id) n
    where n.id = c.id and c.engagement is distinct from n.score`);
  await writeSetting("engagement", { at: new Date().toISOString() });
  return r.rowCount ?? 0;
}

/** When it was last counted. Null: never, so no one has a score yet. */
export const engagementCounted = async (): Promise<string | null> => (await readSetting<{ at: string }>("engagement"))?.at ?? null;
