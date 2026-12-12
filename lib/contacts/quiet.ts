// People who stopped reading. Campaigns leave them out, because mail services judge a sender by how many open.
// They stay subscribed, flows still reach them, and any sign of life brings them back.
import { count, isNotNull, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { contacts } from "@/db/schema";
import { readSetting, writeSetting } from "@/lib/channels/settings";
import { COUNTED } from "@/lib/shop/link";
import { m } from "@/lib/i18n/translate";
import { MIN_EMAILS, SUNSET_MONTHS } from "./quiet-types";

export * from "./quiet-types";

export type Sunset = { months: number | null };
const valid = (n: unknown): n is number | null => n === null || (SUNSET_MONTHS as readonly unknown[]).includes(n);

export async function sunset(): Promise<Sunset> {
  const months = (await readSetting<Sunset>("sunset"))?.months ?? null;
  return { months: valid(months) ? months : null };
}

/** Opened, clicked, ordered, visited the site or signed up there since then. */
const alive = (since: SQL) => sql`(
  exists (select 1 from sends s join events e on e.send_id = s.id where s.contact_id = contacts.id and e.kind in ('open', 'click') and e.created_at > ${since})
  or exists (select 1 from orders o where o.contact_id = contacts.id and o.status in (${sql.join(COUNTED.map((s) => sql`${s}`), sql`, `)}) and o.placed_at > ${since})
  or coalesce(contacts.last_visit_at > ${since}, false)
  or exists (select 1 from site_events v where v.contact_id = contacts.id and v.created_at > ${since}))`;

/** Subscribed, written to often enough, for long enough, and not a sign of life in all that time. */
const silent = (months: number) => {
  const since = sql`(now() - make_interval(months => ${months}))`;
  return sql`contacts.status = 'subscribed' and contacts.created_at < ${since}
    and coalesce(contacts.status_changed_at, contacts.created_at) < ${since}
    and exists (select 1 from sends s join campaigns c on c.id = s.campaign_id where s.contact_id = contacts.id and c.channel = 'email' and s.status = 'sent' and s.sent_at < ${since})
    and (select count(*) from sends s join campaigns c on c.id = s.campaign_id where s.contact_id = contacts.id and c.channel = 'email' and s.status = 'sent' and s.sent_at > ${since}) >= ${MIN_EMAILS}
    and not ${alive(since)}`;
};

/** Those already left out count too. */
export async function countWouldBeQuiet(months: number): Promise<number> {
  const r = await db.execute<{ n: number }>(sql`select count(*)::int as n from contacts where ${silent(months)}`);
  return r.rows[0].n;
}

export async function quietCount(): Promise<number> {
  const [r] = await db.select({ n: count() }).from(contacts).where(isNotNull(contacts.quietAt));
  return r.n;
}

/** Each night, and when the owner turns the rule on: who has been silent for that long. Returns how many. */
export async function sweepQuiet(): Promise<number> {
  const { months } = await sunset();
  if (!months) return 0;
  await wakePeople();
  return (await db.execute(sql`update contacts set quiet_at = now() where contacts.quiet_at is null and ${silent(months)}`)).rowCount ?? 0;
}

/** Whoever showed a sign of life since they went quiet gets campaigns again. */
export async function wakePeople(): Promise<number> {
  return (await db.execute(sql`update contacts set quiet_at = null where contacts.quiet_at is not null and ${alive(sql`contacts.quiet_at`)}`)).rowCount ?? 0;
}

export async function saveSunset(input: { months: unknown }): Promise<{ ok: true; quiet: number } | { ok: false; error: string }> {
  if (!valid(input.months)) return { ok: false, error: m("Choose 3, 6, 9 or 12 months.") };
  const before = (await sunset()).months;
  await writeSetting("sunset", { months: input.months });
  // Another length is another group of people: it is worked out from the start.
  if (input.months !== before) await db.update(contacts).set({ quietAt: null }).where(isNotNull(contacts.quietAt));
  await sweepQuiet();
  return { ok: true, quiet: await quietCount() };
}
