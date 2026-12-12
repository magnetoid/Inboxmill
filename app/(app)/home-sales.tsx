import { tracking } from "@/lib/tracking";
import Link from "next/link";
import { AlertTriangle, ArrowRight, CalendarClock, Check, Lightbulb } from "lucide-react";
import { Badge, Delta, Panel, td, th } from "@/components/ui";
import { Spark } from "@/components/charts";
import { GrowthBars, RevenueChart, Ring } from "@/components/dashboard-charts";
import { audienceChange, comingUp, growth, homeSales, sendingHealth, suggestions, topFlows } from "@/lib/home";
import { money } from "@/lib/money";
import { getFormat, getT } from "@/lib/i18n/server";

export const RANGES = [7, 30, 90] as const;
export type Range = (typeof RANGES)[number];

const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
/** Change in percent, one decimal. Null when there is nothing to compare with. */
const change = (now: number, before: number) => (before ? Math.round(((now - before) / before) * 1000) / 10 : null);
/** At most 14 points, so the small trend lines stay readable. */
const thin = (a: number[]) => (a.length <= 14 ? a : a.filter((_, i) => i % Math.ceil(a.length / 14) === 0 || i === a.length - 1));

function Kpi({ label, value, delta, trend, note }: { label: string; value: string; delta: number | null; trend: number[]; note: string }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-4 shadow-[0_1px_2px_rgba(20,33,61,0.04)]">
      <p className="text-[13px] text-muted">{label}</p>
      <div className="mt-1.5 flex items-end justify-between gap-2">
        <p className="num font-display text-[26px] font-semibold leading-none tracking-tight">{value}</p>
        {trend.length > 1 && <Spark values={trend} color={delta === null || delta >= 0 ? "#2347e6" : "#d8452f"} />}
      </div>
      <p className="mt-2.5 flex items-center gap-1.5 text-xs text-muted">
        {delta !== null && <Delta value={delta} />} {note}
      </p>
    </div>
  );
}

/** Sales, flows, growth, sending health and what is coming up: all from the owner's own data. */
export async function HomeSales({ days }: { days: Range }) {
  const { clickDays } = await tracking();
  const [s, flows, audience, weeks, health, upcoming, ideas] = await Promise.all([
    homeSales(days),
    topFlows(days),
    audienceChange(days),
    growth(12),
    sendingHealth(days),
    comingUp(),
    suggestions(),
  ]);
  const t = await getT();
  const f = await getFormat();
  const int = (n: number) => f.number(n);
  const share = (part: number, whole: number, digits = 1) => (whole ? f.percent(part / whole, digits) : "–");
  const shortDay = (iso: string) => f.dateWith(`${iso}T00:00:00Z`, { day: "numeric", month: "short", timeZone: "UTC" });
  const when = (d: Date) => f.dateWith(d, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  const cur = s.currency;
  const cash = (cents: number) => money(cents, cur, f.locale);
  const perEmail = (cents: number, sent: number) => (sent ? cash(Math.round(cents / sent)) : "–");
  const perNow = s.now.sent ? s.now.earnedCents / s.now.sent : 0;
  const perBefore = s.before.sent ? s.before.earnedCents / s.before.sent : 0;
  const parts = [
    { name: t("Flows"), color: "#2347e6", ...s.split.flows },
    { name: t("Campaigns"), color: "#e9a93a", ...s.split.campaigns },
  ];
  const earned = parts[0].earnedCents + parts[1].earnedCents;
  const bounceRate = health.sent ? health.bounced / health.sent : 0;
  const spamRate = health.sent ? health.complained / health.sent : 0;
  const tab = (d: Range) => `rounded-md px-3 py-1.5 text-[13px] font-medium ${d === days ? "bg-ink text-white" : "text-muted hover:text-ink"}`;

  return (
    <>
      <div className="mb-4 mt-10 flex flex-wrap items-end justify-between gap-3 border-t border-line pt-8">
        <div>
          <h2 className="font-display text-xl font-semibold tracking-tight">{t("Sales and automation")}</h2>
          <p className="mt-1 max-w-[62ch] text-muted">
            {t("An order counts for Inboxmill when it was paid for within {days, plural, one {# day} other {# days}} after a click in one of your emails. Days are in UTC.", { days: clickDays })}
          </p>
        </div>
        <nav className="flex rounded-lg border border-line bg-surface p-0.5" aria-label={t("Period")}>
          {RANGES.map((d) => (
            <Link key={d} href={d === 30 ? "/" : `/?days=${d}`} scroll={false} className={tab(d)} aria-current={d === days ? "page" : undefined}>
              {t("{n} days", { n: d })}
            </Link>
          ))}
        </nav>
      </div>

      {s.shop ? (
        <>
          <div className="mb-5 grid grid-cols-2 gap-4 xl:grid-cols-4">
            <Kpi label={t("Sales from Inboxmill")} value={cash(s.now.earnedCents)} delta={change(s.now.earnedCents, s.before.earnedCents)} trend={thin(s.mill)} note={t("vs. the period before")} />
            <Kpi label={t("Orders from emails")} value={int(s.now.orders)} delta={change(s.now.orders, s.before.orders)} trend={thin(s.orders)} note={t("vs. the period before")} />
            <Kpi label={t("Earned per email sent")} value={perEmail(s.now.earnedCents, s.now.sent)} delta={change(perNow, perBefore)} trend={thin(s.mill.map((v, i) => (s.sent[i] ? v / s.sent[i] : 0)))} note={t("vs. the period before")} />
            <Kpi label={t("Subscribers")} value={int(audience.subscribed)} delta={change(audience.subscribed, audience.subscribed - audience.joined + audience.left)} trend={thin(audience.daily)} note={t("{joined} joined, {left} left", { joined: int(audience.joined), left: int(audience.left) })} />
          </div>

          <div className="mb-5 grid gap-5 xl:grid-cols-[1fr_340px]">
            <Panel
              title={t("Sales")}
              aside={
                <div className="flex gap-4 text-xs text-muted">
                  <span className="flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-[#b4bfd0]" /> {t("Whole shop")}
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full bg-blue" /> {t("From Inboxmill")}
                  </span>
                </div>
              }
            >
              {s.now.storeCents > 0 ? (
                <RevenueChart labels={s.days.map(shortDay)} store={s.store} mill={s.mill} currency={cur} />
              ) : (
                <p className="text-[13px] text-muted">{t("No paid orders in this period.")}</p>
              )}
            </Panel>

            <Panel title={t("Where the sales came from")}>
              {earned > 0 ? (
                <>
                  <div className="flex h-2.5 overflow-hidden rounded-full" aria-hidden="true">
                    {parts.map((p) => (
                      <span key={p.name} style={{ width: `${(p.earnedCents / earned) * 100}%`, background: p.color }} className="border-r-2 border-surface last:border-0" />
                    ))}
                  </div>
                  <ul className="mt-4 divide-y divide-line">
                    {parts.map((p) => (
                      <li key={p.name} className="py-2.5">
                        <div className="flex items-center justify-between">
                          <span className="flex items-center gap-2.5">
                            <span className="h-2.5 w-2.5 rounded-[3px]" style={{ background: p.color }} />
                            {p.name}
                          </span>
                          <span className="num flex items-baseline gap-3">
                            <span className="font-semibold">{cash(p.earnedCents)}</span>
                            <span className="w-11 text-right text-xs text-muted">{share(p.earnedCents, earned, 0)}</span>
                          </span>
                        </div>
                        <p className="num mt-0.5 pl-5 text-xs text-muted">
                          {t("{n, plural, one {{count} order} other {{count} orders}}, {per} per email sent", { n: p.orders, count: int(p.orders), per: perEmail(p.earnedCents, p.sent) })}
                        </p>
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <p className="text-[13px] text-muted">{t("No orders came from your emails in this period.")}</p>
              )}
            </Panel>
          </div>
        </>
      ) : (
        <p className="mb-5 rounded-xl border border-line bg-surface px-5 py-4 text-[13.5px] text-muted">
          {t.rich("Connect your shop in <a>Settings</a> to see what your emails and flows sell.", {
            a: (c) => (
              <Link href="/settings" className="font-semibold text-ink underline">
                {c}
              </Link>
            ),
          })}
        </p>
      )}

      <div className={`mb-5 grid gap-5 ${ideas.length ? "xl:grid-cols-[1fr_340px]" : ""}`}>
        <Panel title={t("Top flows")} aside={<Link href="/flows" className="text-[13px] font-semibold text-blue hover:underline">{t("All flows")}</Link>} flush>
          {flows.length ? (
            <div className="overflow-x-auto">
              <table className="mt-2 w-full">
                <thead>
                  <tr className="border-y border-line bg-mist/50">
                    <th className={th}>{t("Flow")}</th>
                    <th className={`${th} text-right`}>{t("Emails sent")}</th>
                    <th className={`${th} text-right`}>{t("Clicked")}</th>
                    <th className={`${th} text-right`}>{t("Sales")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {flows.map((fl) => (
                    <tr key={fl.id} className="hover:bg-mist/40">
                      <td className={td}>
                        <Link href={`/flows/${fl.id}`} className="flex items-center gap-2 font-medium hover:text-blue">
                          {fl.name}
                          {fl.status !== "live" && <Badge tone="wheat">{fl.status === "paused" ? t("Paused") : t("Draft")}</Badge>}
                        </Link>
                        {s.shop && <p className="num text-xs text-muted">{t("{n, plural, one {1 order} other {{count} orders}}", { n: fl.orders, count: int(fl.orders) })}</p>}
                      </td>
                      <td className={`${td} num text-right`}>{int(fl.sent)}</td>
                      <td className={`${td} num text-right`}>{share(fl.clicked, fl.sent)}</td>
                      <td className={`${td} num text-right font-semibold`}>{s.shop ? cash(fl.earnedCents) : "–"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="px-5 pb-5 pt-2 text-[13px] text-muted">{t("No flow sent an email in this period.")}</p>
          )}
        </Panel>

        {ideas.length > 0 && (
          <section className="rounded-xl bg-ink p-5 text-white" aria-labelledby="ideas">
            <div className="flex items-center justify-between">
              <h2 id="ideas" className="font-display text-base font-semibold">
                {t("Worth doing next")}
              </h2>
              <Lightbulb size={16} className="text-wheat" />
            </div>
            <ul className="mt-3 space-y-3">
              {ideas.map((i) => (
                <li key={i.key} className="rounded-lg bg-white/7 p-3">
                  <p className="font-semibold leading-snug">{i.title}</p>
                  <p className="mt-1 text-[13px] text-white/65">{i.body}</p>
                  <Link href={i.href} className="mt-2 inline-flex items-center gap-1 rounded-md bg-white/10 px-2.5 py-1.5 text-[13px] font-semibold text-white hover:bg-white/18">
                    {i.action} <ArrowRight size={13} className="shrink-0" />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>

      <div className="grid gap-5 xl:grid-cols-3">
        <Panel
          title={t("Audience growth")}
          aside={
            <div className="flex gap-3 text-xs text-muted">
              <span className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-[2px] bg-blue" /> {t("Joined")}
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-[2px] bg-stamp/55" /> {t("Left")}
              </span>
            </div>
          }
        >
          {weeks.some((w) => w.joined || w.left) ? (
            <GrowthBars weeks={weeks.map((w) => ({ ...w, week: shortDay(w.week) }))} />
          ) : (
            <p className="text-[13px] text-muted">{t("Nobody joined or left in the last 12 weeks.")}</p>
          )}
          <p className="mt-3 text-xs text-muted">{t("Per week, the last 12 weeks. Left means unsubscribed, bounced or marked as spam.")}</p>
        </Panel>

        <Panel title={t("Sending health")} aside={<Link href="/reports" className="text-[13px] font-semibold text-blue hover:underline">{t("Details")}</Link>}>
          {health.sent > 0 ? (
            <>
              <div className="flex items-center gap-5">
                <Ring value={Math.floor((health.delivered / health.sent) * 100)} label={t("Delivered, in percent")} />
                <ul className="flex-1 space-y-2 text-[13px]">
                  {[
                    [t("Delivered"), share(health.delivered, health.sent), true],
                    [t("Bounced"), share(health.bounced, health.sent, 2), bounceRate <= 0.02],
                    [t("Marked as spam"), share(health.complained, health.sent, 2), spamRate <= 0.001],
                  ].map(([l, v, ok]) => (
                    <li key={l as string} className="flex items-center justify-between">
                      <span className="flex items-center gap-2 text-muted">
                        {ok ? <Check size={14} className="text-leaf" /> : <AlertTriangle size={14} className="text-stamp" />} {l}
                      </span>
                      <span className="num font-semibold">{v}</span>
                    </li>
                  ))}
                </ul>
              </div>
              {bounceRate > 0.02 && (
                <p className="mt-4 rounded-lg bg-wheat-soft px-3 py-2.5 text-[13px]">
                  {t.rich("<b>More than 2 in 100 emails bounced.</b> Old or mistyped addresses are on your list; check where they came from.", { b: (c) => <span className="font-semibold">{c}</span> })}
                </p>
              )}
              {spamRate > 0.001 && (
                <p className="mt-3 rounded-lg bg-wheat-soft px-3 py-2.5 text-[13px]">
                  {t.rich("<b>More than 1 in 1,000 people marked an email as spam.</b> Gmail and Yahoo start filtering senders above 3 in 1,000.", { b: (c) => <span className="font-semibold">{c}</span> })}
                </p>
              )}
              {health.sleepers > 0 && (
                <p className="mt-3 rounded-lg bg-mist px-3 py-2.5 text-[13px] text-muted">
                  {t.rich("<b>{n, plural, one {1 subscribed person} other {{count} subscribed people}}</b> got 3 or more emails in the last 120 days and opened none.", {
                    n: health.sleepers,
                    count: int(health.sleepers),
                    b: (c) => <span className="font-semibold text-ink">{c}</span>,
                  })}
                </p>
              )}
              <p className="mt-3 text-xs text-muted">{t("Emails that left in this period. Inboxmill cannot see whether an email landed in the inbox or in spam.")}</p>
            </>
          ) : (
            <p className="text-[13px] text-muted">{t("Nothing was sent in this period.")}</p>
          )}
        </Panel>

        <Panel title={t("Coming up")} aside={<CalendarClock size={16} className="text-muted" />} flush>
          {upcoming.length ? (
            <ol className="mt-2 divide-y divide-line">
              {upcoming.map((u) => (
                <li key={`${u.kind}-${u.id}`} className="flex items-start gap-3 px-5 py-3">
                  <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${u.kind === "social" ? "bg-leaf" : "bg-blue"}`} />
                  <div className="min-w-0">
                    <Link href={u.kind === "social" ? `/social/${u.id}` : `/campaigns/${u.id}`} className="block truncate font-medium hover:text-blue">
                      {u.kind === "social" ? t(u.name) : u.name}
                    </Link>
                    <p className="text-xs text-muted">{t(u.detail)}</p>
                  </div>
                  <time dateTime={u.at.toISOString()} className="num ml-auto shrink-0 text-xs text-muted">
                    {when(u.at)}
                  </time>
                </li>
              ))}
            </ol>
          ) : (
            <p className="px-5 pb-5 pt-2 text-[13px] text-muted">{t("Nothing is scheduled for the next 14 days.")}</p>
          )}
        </Panel>
      </div>
    </>
  );
}
