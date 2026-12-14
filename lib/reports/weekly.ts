// Last week's numbers by email, for the people of the team the owner chose. Sent on Monday morning in the workspace's time zone.
import { eq, like, sql } from "drizzle-orm";
import { controlDb, db } from "@/db";
import { settings, user } from "@/db/schema";
import { deliveryByProvider } from "@/lib/campaigns/delivery";
import { quietZone, readSetting, writeSetting } from "@/lib/channels/settings";
import { escapeHtml } from "@/lib/email/merge";
import { formatFor } from "@/lib/format";
import { paidIn } from "@/lib/home";
import { isLocale, type Locale } from "@/lib/i18n/locales";
import { catalogFor } from "@/lib/i18n/server";
import { m, makeT } from "@/lib/i18n/translate";
import { getActiveProvider } from "@/lib/providers";
import { listMembers, type Member } from "@/lib/team";
import { publicUrl } from "@/lib/workspace/context";

const DAY = 86_400_000;
const FROM_HOUR = 8;
const TO_HOUR = 20;
const SENT = "weekly_report_sent:";

export async function weeklyMembers(): Promise<string[]> {
  const ids = (await readSetting<{ members: unknown }>("weekly_report"))?.members;
  return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : [];
}
export async function saveWeekly(raw: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!Array.isArray(raw)) return { ok: false, error: m("Choose who gets it.") };
  const team = new Set((await listMembers()).map((x) => x.id));
  await writeSetting("weekly_report", { members: [...new Set(raw)].filter((x) => typeof x === "string" && team.has(x)) });
  return { ok: true };
}

/** What the clock on the wall says there. `weekday` 1 is Monday. */
function clock(at: Date, timeZone: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(at).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
  const midnight = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day));
  return { hour: Number(p.hour), weekday: new Date(midnight).getUTCDay() || 7, midnight, offset: asUtc - Math.floor(at.getTime() / 1000) * 1000 };
}
/** The moment a day begins there. `day`: its midnight as if the place were in UTC. */
function begins(day: number, timeZone: string): Date {
  const guess = new Date(day - clock(new Date(day), timeZone).offset);
  return new Date(day - clock(guess, timeZone).offset);
}
/** The Monday to Sunday just gone and the one before it. `monday`: the first day of this week. */
export function lastWeek(now: Date, timeZone: string) {
  const c = clock(now, timeZone);
  const monday = c.midnight - (c.weekday - 1) * DAY;
  return { monday: new Date(monday).toISOString().slice(0, 10), first: new Date(monday - 7 * DAY), last: new Date(monday - DAY), before: begins(monday - 14 * DAY, timeZone), from: begins(monday - 7 * DAY, timeZone), to: begins(monday, timeZone) };
}

type Numbers = { storeCents: number; earnedCents: number; orders: number; sent: number; opened: number; clicked: number; joined: number; left: number };
async function numbers(from: Date, to: Date): Promise<Numbers> {
  const { paid } = await paidIn();
  const within = (col: ReturnType<typeof sql>) => sql`${col} >= ${from.toISOString()}::timestamptz and ${col} < ${to.toISOString()}::timestamptz`;
  const [r] = (
    await db.execute<Record<string, string>>(sql`
      select o.*, s.*,
        (select count(*) from contacts c where c.status <> 'pending' and ${within(sql`c.created_at`)}) as joined,
        (select count(*) from suppressions x where ${within(sql`x.created_at`)}) as gone
      from (select coalesce(sum(o.total_cents), 0) as store, coalesce(sum(o.total_cents) filter (where o.campaign_id is not null), 0) as earned, count(*) as orders from orders o where ${paid} and ${within(sql`o.placed_at`)}) o,
        (select count(*) as sent, count(*) filter (where s.first_opened_at is not null or s.first_clicked_at is not null) as opened, count(*) filter (where s.first_clicked_at is not null) as clicked
          from sends s where s.phone is null and s.status in ('sent', 'bounced', 'complained') and ${within(sql`s.sent_at`)}) s`)
  ).rows;
  return { storeCents: Number(r.store), earnedCents: Number(r.earned), orders: Number(r.orders), sent: Number(r.sent), opened: Number(r.opened), clicked: Number(r.clicked), joined: Number(r.joined), left: Number(r.gone) };
}
/** The email that sold most in the week, else the one most people clicked in. */
async function bestEmail(from: Date, to: Date): Promise<{ id: string; name: string; cents: number; clicked: number } | null> {
  const { paid } = await paidIn();
  const a = from.toISOString();
  const b = to.toISOString();
  const r = await db.execute<{ id: string; name: string; cents: string; clicked: number }>(sql`
    select * from (select c.id, c.name,
      (select coalesce(sum(o.total_cents), 0)::bigint from orders o where o.campaign_id = c.id and ${paid} and o.placed_at >= ${a}::timestamptz and o.placed_at < ${b}::timestamptz) as cents,
      (select count(*)::int from sends s where s.campaign_id = c.id and s.phone is null and s.first_clicked_at >= ${a}::timestamptz and s.first_clicked_at < ${b}::timestamptz) as clicked
      from campaigns c where c.channel = 'email') x
    where cents > 0 or clicked > 0 order by cents desc, clicked desc, name limit 1`);
  const x = r.rows[0];
  return x ? { id: x.id, name: x.name, cents: Number(x.cents), clicked: x.clicked } : null;
}

export async function weeklyNumbers(now: Date = new Date()) {
  const week = lastWeek(now, await quietZone());
  const { shop, currency } = await paidIn();
  const [is, was, best, delivery] = await Promise.all([numbers(week.from, week.to), numbers(week.before, week.from), bestEmail(week.from, week.to), deliveryByProvider(30)]);
  return { week, shop, currency, is, was, best, trouble: delivery.some((d) => d.warnings.length > 0) };
}
export type Weekly = Awaited<ReturnType<typeof weeklyNumbers>>;
const silent = (x: Numbers) => !x.orders && !x.sent && !x.joined && !x.left;

/** The email itself, in the reader's language. */
export async function weeklyEmail(w: Weekly, locale: Locale): Promise<{ subject: string; html: string; text: string }> {
  const t = makeT(locale, catalogFor(locale));
  const f = formatFor(locale);
  const day = (d: Date) => f.dateWith(d, { day: "numeric", month: "short", timeZone: "UTC" });
  const period = `${day(w.week.first)} – ${day(w.week.last)}`;
  const money = (cents: number) => f.money(cents, w.currency);
  const row = (label: string, is: number, was: number, show: (n: number) => string = f.number) => ({ label, value: show(is), was: show(was), is, before: was });
  const rows = [
    ...(w.shop ? [row(t("Sales"), w.is.storeCents, w.was.storeCents, money), row(t("From your emails"), w.is.earnedCents, w.was.earnedCents, money), row(t("Orders"), w.is.orders, w.was.orders)] : []),
    row(t("Emails sent"), w.is.sent, w.was.sent),
    row(t("Opened"), w.is.opened, w.was.opened),
    row(t("Clicked"), w.is.clicked, w.was.clicked),
    row(t("Joined"), w.is.joined, w.was.joined),
    row(t("Left the list"), w.is.left, w.was.left),
  ];
  const best = w.best && (w.best.cents > 0 ? t("Best email: “{name}”, {money} in sales.", { name: w.best.name, money: money(w.best.cents) }) : t("Best email: “{name}”, {n, plural, one {# person} other {# people}} clicked.", { name: w.best.name, n: w.best.clicked }));
  const trouble = w.trouble ? t("A mail service is treating your emails badly. Reports says which one and what to do.") : null;
  const link = await publicUrl("/reports");
  const why = t("You get this because you were chosen in Reports, under “Weekly email”. It can be turned off there.");
  const subject = w.shop ? t("Last week: {money} in sales", { money: money(w.is.storeCents) }) : t("Last week: {n, plural, one {# email} other {# emails}} sent", { n: w.is.sent });
  const cell = "padding:9px 0;border-bottom:1px solid #dce2ea;font-size:15px;line-height:20px";
  const html = `<!DOCTYPE html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(subject)}</title></head><body style="margin:0;background:#eef1f5;font-family:-apple-system,'Segoe UI',Roboto,Arial,sans-serif;color:#14213d">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:12px"><tr><td style="padding:28px">
<h1 style="margin:0;font-size:22px;line-height:28px">${escapeHtml(t("Your week"))}</h1>
<p style="margin:4px 0 18px;color:#5b6475;font-size:14px">${escapeHtml(period)}</p>
<table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse"><thead><tr><td></td><th scope="col" align="right" style="padding-bottom:6px;font-size:12px;color:#5b6475;font-weight:500">${escapeHtml(t("Last week"))}</th><th scope="col" align="right" style="padding-bottom:6px;font-size:12px;color:#5b6475;font-weight:500">${escapeHtml(t("The week before"))}</th></tr></thead><tbody>
${rows.map((r) => `<tr><th scope="row" align="left" style="${cell};font-weight:400">${escapeHtml(r.label)}</th><td align="right" style="${cell};font-weight:600">${escapeHtml(r.value)}</td><td align="right" style="${cell};color:#5b6475">${escapeHtml(r.was)}</td></tr>`).join("\n")}
</tbody></table>
${best ? `<p style="margin:18px 0 0;font-size:15px;line-height:22px">${escapeHtml(best)}</p>` : ""}${trouble ? `<p style="margin:14px 0 0;padding:10px 14px;background:#fdf3df;border-radius:8px;font-size:14px;line-height:20px">${escapeHtml(trouble)}</p>` : ""}
<p style="margin:22px 0 0"><a href="${escapeHtml(link)}" style="display:inline-block;background:#2347e6;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:11px 18px;border-radius:8px">${escapeHtml(t("Open Reports"))}</a></p>
</td></tr></table><p style="max-width:520px;margin:14px auto 0;color:#5b6475;font-size:12px;line-height:18px">${escapeHtml(why)}</p></td></tr></table></body></html>`;
  const text = [t("Your week"), period, "", ...rows.map((r) => `${r.label}: ${r.value} (${t("The week before")}: ${r.was})`), ...(best ? ["", best] : []), ...(trouble ? ["", trouble] : []), "", `${t("Open Reports")}: ${link}`, "", why].join("\n");
  return { subject: subject.replace(/[\r\n]+/g, " ").slice(0, 200), html, text };
}

const languageOf = async (id: string): Promise<Locale> => {
  const [u] = await controlDb.select({ locale: user.locale }).from(user).where(eq(user.id, id));
  return isLocale(u?.locale) ? u.locale : "en";
};
async function post(to: Member, w: Weekly) {
  const active = await getActiveProvider();
  if (!active) return { ok: false as const, permanent: true, error: m("Connect a mail service first, in Settings.") };
  return active.provider.send({ to: to.email, ...(await weeklyEmail(w, await languageOf(to.id))), headers: {} });
}

/** Called every quarter of an hour. Sends on Monday, once to each person, even when two workers look at the same moment. Returns how many went. */
export async function sendWeekly(now: Date = new Date()): Promise<number> {
  const c = clock(now, await quietZone());
  if (c.weekday !== 1 || c.hour < FROM_HOUR || c.hour >= TO_HOUR) return 0;
  const chosen = await weeklyMembers();
  if (!chosen.length || !(await getActiveProvider())) return 0;
  const team = (await listMembers()).filter((x) => chosen.includes(x.id));
  let w: Weekly | null = null;
  let sent = 0;
  for (const person of team) {
    const { monday } = lastWeek(now, await quietZone());
    const key = `${SENT}${monday}:${person.id}`;
    if (await readSetting(key)) continue;
    w ??= await weeklyNumbers(now);
    if (silent(w.is) && silent(w.was)) return 0;
    // Written before it goes: a crash in between loses one email rather than sending it twice.
    const [mine] = await db.insert(settings).values({ key, value: { at: now.toISOString() } }).onConflictDoNothing().returning({ key: settings.key });
    if (!mine) continue;
    const r = await post(person, w).catch((e) => ({ ok: false as const, permanent: true, error: e instanceof Error ? e.message : String(e), scope: undefined }));
    if (r.ok) sent += 1;
    else {
      console.error(`[reports] the weekly email did not go: ${r.error}`);
      // Surely not delivered, and may work later. When that is not certain, it is not tried again.
      if (!r.permanent && r.scope !== "unknown") await db.delete(settings).where(eq(settings.key, key));
    }
    await db.delete(settings).where(sql`${like(settings.key, `${SENT.replace(/_/g, "\\_")}%`)} and ${settings.key} < ${`${SENT}${new Date(Date.parse(monday) - 28 * DAY).toISOString().slice(0, 10)}`}`);
  }
  return sent;
}

/** Last week's email to the person who asks, at once. */
export async function sendWeeklyTo(memberId: string, now: Date = new Date()): Promise<{ ok: true; to: string } | { ok: false; error: string }> {
  const person = (await listMembers()).find((x) => x.id === memberId);
  if (!person) return { ok: false, error: m("That person is not in the team.") };
  const r = await post(person, await weeklyNumbers(now));
  return r.ok ? { ok: true, to: person.email } : { ok: false, error: r.error };
}
