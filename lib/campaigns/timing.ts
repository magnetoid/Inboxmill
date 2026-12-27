// When each person gets a campaign, how often a person may be written to, and how fast a new sending address may go.
import { m } from "@/lib/i18n/translate";
import { sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { contacts } from "@/db/schema";
import { campaignRecipientsWhere } from "./audience";
import { quietZone, readSetting, writeSetting } from "@/lib/channels/settings";
import { HABIT_DAYS, HABIT_MIN_OPENS, WARMUP_DAYS, warmupCap, type SendingRules, type SendTime } from "./timing-types";

export * from "./timing-types";

const at = (d: Date) => sql`${d.toISOString()}::timestamptz`;
const NO_RULES: SendingRules = { limitHours: null, warmupFrom: null, warmupZone: null };

export async function sendingRules(): Promise<SendingRules> {
  return { ...NO_RULES, ...((await readSetting<Partial<SendingRules>>("sending")) ?? {}) };
}

export async function saveSendingRules(input: { limitHours: number | null; warmup: boolean }, now = new Date()): Promise<{ ok: true } | { ok: false; error: string }> {
  const h = input.limitHours;
  if (h !== null && (!Number.isInteger(h) || h < 1 || h > 720)) return { ok: false, error: m("Choose between 1 and 720 hours.") };
  const before = await sendingRules();
  // Saving again does not start a warm-up over.
  const running = !!before.warmupFrom && warmupCap(before.warmupFrom, dayIn(now, before.warmupZone ?? (await ownerZone()))) !== null;
  // Its days keep the time zone it began in: a change of zone must not skip to a higher ceiling.
  const zone = await ownerZone();
  const warmup = !input.warmup ? { warmupFrom: null, warmupZone: null } : running ? { warmupFrom: before.warmupFrom, warmupZone: before.warmupZone } : { warmupFrom: dayIn(now, zone), warmupZone: zone };
  await writeSetting("sending", { limitHours: h, ...warmup });
  return { ok: true };
}

/** The date in a time zone, as YYYY-MM-DD. */
function dayIn(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** The owner's time zone as the database spells it, or UTC when it does not know it. */
export async function ownerZone(): Promise<string> {
  const zone = await quietZone();
  return (await db.execute<{ name: string }>(sql`select name from pg_timezone_names where lower(name) = ${zone.toLowerCase()} limit 1`)).rows[0]?.name ?? "UTC";
}

export type Warmup = { cap: number; left: number; nextDay: Date; day: number };
/** How many campaign emails may still go out today while a new address warms up. Null when there is no warm-up. */
export async function warmupToday(now = new Date()): Promise<Warmup | null> {
  const { warmupFrom, warmupZone } = await sendingRules();
  if (!warmupFrom) return null;
  const zone = warmupZone ?? (await ownerZone());
  const day = dayIn(now, zone);
  const cap = warmupCap(warmupFrom, day);
  if (cap === null) return null;
  const start = sql`date_trunc('day', ${at(now)} at time zone ${zone})`;
  const [r] = (
    await db.execute<{ used: number; next: string }>(
      sql`select (select count(*)::int from sends s join campaigns c on c.id = s.campaign_id
                  where c.channel = 'email' and s.handed_at >= ${start} at time zone ${zone} and s.status in ('handing', 'sent', 'bounced', 'complained', 'unconfirmed')) as used,
                 (${start} + interval '1 day') at time zone ${zone} as next`,
    )
  ).rows;
  return { cap, left: Math.max(0, cap - r.used), nextDay: new Date(r.next), day: Math.round((Date.parse(day) - Date.parse(warmupFrom)) / 86_400_000) + 1 };
}
export { WARMUP_DAYS };

/**
 * Another email reached the person within the message limit. Messages about their order do not count. Other flow emails do, but are never held back themselves.
 * For a campaign that goes again to people who did not open it, the first one does not count: they all had that.
 */
export async function hadEmailLately(contactId: string, c: { id: string; resendOf: string | null }, hours: number, now = new Date()): Promise<boolean> {
  const r = await db.execute(
    sql`select 1 from sends s join campaigns c on c.id = s.campaign_id left join flows f on f.id = c.flow_id
        where not coalesce(f.transactional, false) and s.contact_id = ${contactId} and s.campaign_id <> ${c.id} and s.campaign_id is distinct from ${c.resendOf}::uuid and c.channel = 'email' and s.status in ('sent', 'handing', 'unconfirmed')
          and coalesce(s.sent_at, s.handed_at) > ${at(now)} - make_interval(hours => ${hours}) limit 1`,
  );
  return r.rows.length > 0;
}
/** Of the people a campaign would reach now, how many the message limit would leave out. */
export async function countLimited(c: Parameters<typeof campaignRecipientsWhere>[0], hours: number): Promise<number> {
  const who = await campaignRecipientsWhere(c);
  const r = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from ${contacts} where ${who} and exists (
          select 1 from sends s join campaigns k on k.id = s.campaign_id left join flows f on f.id = k.flow_id
          where not coalesce(f.transactional, false) and s.contact_id = ${contacts.id} and s.campaign_id is distinct from ${c.resendOf ?? null}::uuid and k.channel = 'email' and s.status in ('sent', 'handing', 'unconfirmed') and coalesce(s.sent_at, s.handed_at) > now() - make_interval(hours => ${hours}))`,
  );
  return r.rows[0].n;
}
export const limitReason = (hours: number) => `Had another email within ${hours} ${hours === 1 ? "hour" : "hours"}.`;

type Timed = { sendTime: string; sendHour: number };
/**
 * For `insert into sends … select … from contacts`: the joins that work out each person's own moment, and the moment itself.
 * Null means at once. A moment that began less than an hour ago counts as now.
 */
export async function momentFor(c: Timed, start: Date): Promise<{ joins: SQL; moment: SQL }> {
  if ((c.sendTime as SendTime) === "once") return { joins: sql``, moment: sql`null::timestamptz` };
  const zone = await ownerZone();
  // A browser can name a time zone the database does not know: the owner's stands in for it.
  const known = (await db.execute<{ z: string }>(sql`select t.z from (select distinct time_zone as z from contacts where time_zone is not null) t where t.z in (select name from pg_timezone_names)`)).rows.map((r) => r.z);
  const zoneIn = (column: SQL) => (known.length ? sql`case when ${column} in (${sql.join(known.map((z) => sql`${z}`), sql`, `)}) then ${column} else ${zone} end` : sql`${zone}::text`);
  const habits = sql`select o.contact_id, extract(hour from o.first_opened_at at time zone ${zoneIn(sql`p.time_zone`)})::int as h, count(*)::int as n, max(o.first_opened_at) as last
      from sends o join contacts p on p.id = o.contact_id where o.first_opened_at > ${at(start)} - make_interval(days => ${HABIT_DAYS}) group by 1, 2`;
  let hour = sql`${c.sendHour}::int`;
  let own = sql``;
  if (c.sendTime === "habit") {
    // For people without opens: the hour most opens fall in, once there are enough of them to say so.
    const [most] = (await db.execute<{ h: number; total: number }>(sql`select h, (sum(sum(n)) over ())::int as total from (${habits}) g group by h order by sum(n) desc, h limit 1`)).rows;
    const usual = most && most.total >= HABIT_MIN_OPENS ? most.h : c.sendHour;
    own = sql`left join (select distinct on (contact_id) contact_id, h from (${habits}) g order by contact_id, n desc, last desc) habit on habit.contact_id = contacts.id`;
    hour = sql`coalesce(habit.h, ${usual}::int)`;
  }
  const day = sql`date_trunc('day', ${at(start)} at time zone tz.z)`;
  return {
    joins: sql`${own} cross join lateral (select ${zoneIn(sql`contacts.time_zone`)} as z, ${hour} as h) tz
      cross join lateral (select (${day} + make_interval(hours => tz.h)) at time zone tz.z as first, (${day} + interval '1 day' + make_interval(hours => tz.h)) at time zone tz.z as second) m`,
    moment: sql`case when m.first + interval '1 hour' > ${at(start)} then greatest(m.first, ${at(start)}) else m.second end`,
  };
}

/** A time zone name worth keeping, or null. */
export function cleanZone(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 60 || !/^[A-Za-z0-9_+\-/]+$/.test(raw)) return null;
  try {
    new Intl.DateTimeFormat("en", { timeZone: raw });
    return raw;
  } catch {
    return null;
  }
}
