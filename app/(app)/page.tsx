import type { ReactNode } from "react";
import Link from "next/link";
import { AlertTriangle, Check, ChevronRight } from "lucide-react";
import { Overview, type Metric } from "@/components/overview";
import { Period } from "@/components/period";
import { Badge, PageHeader, type Tone } from "@/components/ui";
import { waitingRequests } from "@/lib/mcp/connection-requests";
import { listBoosts } from "@/lib/social/boosts";
import { reviewCounts, suggestedReviewReplies } from "@/lib/reviews/service";
import { suggestedReplies } from "@/lib/social/inbox";
import { listPosts } from "@/lib/social/posts";
import { requireUser } from "@/lib/session";
import { listCampaignPage, type CampaignStatus } from "@/lib/campaigns/service";
import { listStats, overviewStats } from "@/lib/campaigns/stats";
import { audienceChange, comingUp, firstSteps, homeSales, homeState, sendingHealth, stoppedFlows, suggestions, topFlows } from "@/lib/home";
import { money } from "@/lib/money";
import { tracking } from "@/lib/tracking";
import { NewCampaign } from "@/components/new-campaign";
import { getFormat, getT } from "@/lib/i18n/server";
import { m } from "@/lib/i18n/translate";
import { titled } from "@/lib/page-title";

const RANGES = [7, 30, 90] as const;
const statusLabel: Record<CampaignStatus, [string, Tone]> = {
  draft: [m("Draft"), "grey"],
  scheduled: [m("Scheduled"), "wheat"],
  sending: [m("Sending"), "blue"],
  paused: [m("Paused"), "wheat"],
  sent: [m("Sent"), "leaf"],
  cancelled: [m("Cancelled"), "grey"],
  awaiting_approval: [m("Waiting for approval"), "wheat"],
};

export const generateMetadata = titled(m("Home"));

/** Change in percent, one decimal. Null when there is nothing to compare with. */
const change = (now: number, before: number) => (before ? Math.round(((now - before) / before) * 1000) / 10 : null);
const all = "text-[13px] font-medium text-muted hover:text-blue";
const soft = "text-[13px] text-muted";

function Block({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="rounded-2xl bg-surface p-5 sm:p-6">
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <h2 className="font-display text-base font-semibold">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** A line that leads somewhere: what it is on the left, its one or two figures on the right. */
function Line({ href, name, sub, children }: { href: string; name: ReactNode; sub?: ReactNode; children?: ReactNode }) {
  return (
    <li>
      <Link href={href} className="group -mx-3 flex items-center gap-4 rounded-xl px-3 py-2.5 hover:bg-mist">
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{name}</span>
          {sub && <span className="num block truncate text-xs text-muted">{sub}</span>}
        </span>
        {children}
        <ChevronRight size={15} aria-hidden="true" className="nudge shrink-0 text-muted/60" />
      </Link>
    </li>
  );
}

function Figure({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="num block w-16 shrink-0 text-right">
      <span className="block font-semibold">{children}</span>
      <span className="block truncate text-xs text-muted">{label}</span>
    </span>
  );
}

export default async function Home({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  const owner = await requireUser("view");
  const [t, f] = await Promise.all([getT(), getFormat()]);
  const asked = Number((await searchParams).days);
  const days = RANGES.find((d) => d === asked) ?? 30;
  const int = (n: number) => f.number(n);
  const pct = (part: number, whole: number, digits = 1) => (whole ? f.percent(part / whole, digits) : "–");
  const shortDay = (iso: string) => f.dateWith(`${iso}T00:00:00Z`, { day: "numeric", month: "short", timeZone: "UTC" });
  const when = (d: Date) => f.dateWith(d, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

  const [{ started, figures }, { rows: top }, { total: approvals }, stopped, requests, posts, boosts, replies, { pending: reviews }, answers] = await Promise.all([
    homeState(),
    listCampaignPage(undefined, 1, 5),
    listCampaignPage(["awaiting_approval"], 1, 1),
    stoppedFlows(),
    waitingRequests(),
    listPosts({ statuses: ["awaiting_approval"] }),
    listBoosts(),
    suggestedReplies(),
    reviewCounts(),
    suggestedReviewReplies(),
  ]);
  const boostsWaiting = boosts.filter((b) => b.boost.status === "awaiting_approval").length;
  const waiting = [
    ...stopped.map((x) => ({ n: x.emails, href: `/flows/${x.id}`, text: `${x.name}: ${t("{n, plural, one {# email paused} other {# emails paused}}", { n: x.emails })}` })),
    { n: approvals, href: "/campaigns?status=approval", text: t("{n, plural, one {1 campaign waits} other {{count} campaigns wait}} for your approval", { n: approvals, count: int(approvals) }) },
    { n: posts.length, href: "/social?status=approval", text: t("{n, plural, one {1 social post waits} other {{count} social posts wait}} for your approval", { n: posts.length, count: int(posts.length) }) },
    { n: boostsWaiting, href: "/social/boosts", text: t("{n, plural, one {1 boost waits} other {{count} boosts wait}} for your approval", { n: boostsWaiting, count: int(boostsWaiting) }) },
    { n: requests, href: "/settings", text: t("{n, plural, one {1 connection change waits} other {{count} connection changes wait}} for your approval", { n: requests, count: int(requests) }) },
    { n: replies, href: "/social/inbox", text: t("{n, plural, one {1 suggested answer waits} other {{count} suggested answers wait}} for your approval", { n: replies, count: int(replies) }) },
    { n: reviews, href: "/reviews", text: t("{n, plural, one {1 product review waits} other {{count} product reviews wait}} for your decision", { n: reviews, count: int(reviews) }) },
    { n: answers, href: "/reviews?answers=waiting", text: t("{n, plural, one {1 suggested answer to a review waits} other {{count} suggested answers to reviews wait}} for your approval", { n: answers, count: int(answers) }) },
  ].filter((w) => w.n > 0);
  const first = owner.name.split(/\s+/)[0];

  return (
    <>
      <PageHeader
        title={first ? t("Hello, {name}", { name: first }) : t("Hello")}
        lead={started ? undefined : t("Four steps to your first campaign.")}
        actions={
          <>
            {figures && <Period days={days} ranges={RANGES} />}
            <NewCampaign />
          </>
        }
      />

      {waiting.length > 0 && (
        <nav aria-label={t("Waiting for you")} className="mb-4 rounded-2xl bg-wheat-soft p-2">
          <ul>
            {waiting.map((w) => (
              <li key={w.href}>
                <Link href={w.href} className="group flex items-center gap-3 rounded-xl px-3 py-2.5 text-[13.5px] font-semibold hover:bg-wheat/20 sm:px-4">
                  <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-wheat" />
                  {w.text}
                  <ChevronRight size={15} aria-hidden="true" className="nudge ml-auto shrink-0" />
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      )}

      {!started && <Steps />}
      {figures && <Figures />}
    </>
  );

  /** What to do before there is anything to show. */
  async function Steps() {
    const ready = await firstSteps();
    const steps = [
      { done: ready.provider, title: t("Connect a mail provider"), body: t("The service that delivers your emails, such as Postmark, Resend, Mailgun, SendGrid, Amazon SES or any SMTP server. Nothing is sent until you connect one."), href: "/settings#mail", action: t("Open Settings") },
      { done: ready.address, title: t("Add your business name and postal address"), body: t("They go under every email. Emails are not sent without them."), href: "/settings#brand", action: t("Open Brand settings") },
      { done: ready.contacts, title: t("Import contacts"), body: t("Upload a CSV file of people who agreed to hear from you."), href: "/audience/import", action: t("Import a CSV") },
      { done: false, title: t("Send a campaign"), body: t("Write it, send yourself a test, then send it to everyone or to a saved filter."), href: "/campaigns", action: t("Go to Campaigns") },
    ];
    const next = steps.findIndex((s) => !s.done);
    return (
      <ol aria-label={t("Get started")} className="mb-4 divide-y divide-line rounded-2xl bg-surface px-5 sm:px-6">
        {steps.map((s, i) => (
          <li key={s.title} className="flex flex-wrap items-center gap-4 py-5">
            <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-full text-[13px] font-semibold ${s.done ? "bg-leaf text-white" : i === next ? "bg-ink text-white" : "bg-mist text-muted"}`} aria-label={s.done ? t("Done") : t("Step {n}", { n: i + 1 })}>
              {s.done ? <Check size={16} /> : i + 1}
            </span>
            <div className="min-w-0 flex-1">
              <p className={`font-semibold ${s.done ? "text-muted line-through" : ""}`}>{s.title}</p>
              <p className={soft}>{s.body}</p>
            </div>
            {!s.done && (
              <Link href={s.href} className={`inline-flex h-9 items-center rounded-lg px-3.5 text-[13px] font-semibold ${i === next ? "bg-blue text-white hover:bg-[#1b39c4]" : "border border-line hover:bg-mist"}`}>
                {s.action}
              </Link>
            )}
          </li>
        ))}
      </ol>
    );
  }

  async function Figures() {
    const [s, o, audience, health, flows, upcoming, ideas, stats, { clickDays }] = await Promise.all([
      homeSales(days),
      overviewStats(days),
      audienceChange(days),
      sendingHealth(days),
      topFlows(days),
      comingUp(4),
      suggestions(),
      listStats(top.map((c) => c.id), { unsubscribed: false }),
      tracking(),
    ]);
    const cash = (cents: number) => money(cents, s.currency, f.locale);
    const sent: Metric = { key: "sent", label: t("Emails sent"), value: s.now.sent, kind: "count", delta: change(s.now.sent, s.before.sent), values: s.sent };
    const people: Metric = {
      key: "people",
      label: t("Subscribers"),
      value: audience.subscribed,
      kind: "count",
      level: true,
      delta: change(audience.subscribed, audience.subscribed - audience.joined + audience.left),
      note: t("{joined} joined, {left} left", { joined: int(audience.joined), left: int(audience.left) }),
      values: audience.daily,
    };
    const metrics: Metric[] = s.shop
      ? [
          { key: "sales", label: t("Sales from Inboxmill"), value: s.now.earnedCents, kind: "money", delta: change(s.now.earnedCents, s.before.earnedCents), values: s.mill, whole: { label: t("Whole shop"), values: s.store } },
          { key: "orders", label: t("Orders from emails"), value: s.now.orders, kind: "count", delta: change(s.now.orders, s.before.orders), values: s.orders },
          { ...sent, note: s.now.sent ? t("{amount} earned per email", { amount: cash(Math.round(s.now.earnedCents / s.now.sent)) }) : undefined },
          people,
        ]
      : [
          sent,
          { key: "opened", label: t("Opened"), value: o.opened, kind: "count", delta: null, note: t("{pct} of delivered", { pct: pct(o.opened, o.delivered) }), values: o.byDay.map((d) => d.opened) },
          { key: "clicked", label: t("Clicked"), value: o.clicked, kind: "count", delta: null, note: t("{pct} of delivered", { pct: pct(o.clicked, o.delivered) }), values: o.byDay.map((d) => d.clicked) },
          people,
        ];
    const way = [
      { label: t("Sent"), value: o.sent },
      { label: t("Delivered"), value: o.delivered },
      { label: t("Opened"), value: o.opened },
      { label: t("Clicked"), value: o.clicked },
    ];
    const strong = (c: ReactNode) => <span className="font-semibold text-ink">{c}</span>;
    const trouble = [
      health.bounced > health.sent * 0.02 && t.rich("<b>More than 2 in 100 emails bounced.</b> Old or mistyped addresses are on your list; check where they came from.", { b: strong }),
      health.complained > health.sent * 0.001 && t.rich("<b>More than 1 in 1,000 people marked an email as spam.</b> Gmail and Yahoo start filtering senders above 3 in 1,000.", { b: strong }),
    ].filter(Boolean);

    return (
      <div className="space-y-4">
        <div>
          <Overview metrics={metrics} labels={s.days.map(shortDay)} currency={s.currency} />
          <p className="mt-2.5 px-4 text-xs text-muted sm:px-6">
            {t("The arrows compare with the {days} days before.", { days })}{" "}
            {s.shop
              ? t("An order counts for Inboxmill when it was paid for within {days, plural, one {# day} other {# days}} after a click in one of your emails. Days are in UTC.", { days: clickDays })
              : t.rich("Selling online? Connect your shop in <a>Settings</a> to see what your emails and flows sell.", { a: (c) => <Link href="/settings#shop" className="font-semibold text-ink underline">{c}</Link> })}
          </p>
        </div>

        <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
          <div className="space-y-4">
            {top.length > 0 && <Block title={t("Latest campaigns")} aside={<Link href="/campaigns" className={all}>{t("All campaigns")}</Link>}>
              <ul>
                {top.map((c) => {
                  const [label, tone] = statusLabel[c.status];
                  const st = stats.get(c.id)!;
                  return (
                    <Line key={c.id} href={c.status === "draft" ? `/campaigns/${c.id}/edit` : `/campaigns/${c.id}`} name={c.name} sub={st.recipients ? t("{n, plural, one {{count} recipient} other {{count} recipients}}", { n: st.recipients, count: int(st.recipients) }) : t("Not sent yet")}>
                      {c.status !== "sent" && <Badge tone={tone}>{t(label)}</Badge>}
                      {st.delivered > 0 && (
                        <span className="flex gap-4">
                          <Figure label={t("Opened")}>{pct(st.opened, st.delivered, 0)}</Figure>
                          <span className="hidden sm:block"><Figure label={t("Clicked")}>{pct(st.clicked, st.delivered, 0)}</Figure></span>
                        </span>
                      )}
                    </Line>
                  );
                })}
              </ul>
            </Block>}

            <Block title={t("Top flows")} aside={<Link href="/flows" className={all}>{t("All flows")}</Link>}>
              {flows.length ? (
                <ul>
                  {flows.map((x) => (
                    <Line key={x.id} href={`/flows/${x.id}`} name={x.name} sub={`${t("{n, plural, one {{count} email} other {{count} emails}}", { n: x.sent, count: int(x.sent) })}${s.shop ? `, ${t("{n, plural, one {1 order} other {{count} orders}}", { n: x.orders, count: int(x.orders) })}` : ""}`}>
                      {x.status !== "live" && <Badge tone="wheat">{x.status === "paused" ? t("Paused") : t("Draft")}</Badge>}
                      <span className="num shrink-0 font-semibold">{s.shop ? cash(x.earnedCents) : pct(x.clicked, x.sent, 0)}</span>
                    </Line>
                  ))}
                </ul>
              ) : (
                <p className={soft}>{t("No flow sent an email in this period.")}</p>
              )}
            </Block>
          </div>

          <div className="space-y-4">
            <Block title={t("From sent to clicked")} aside={<Link href="/reports" className={all}>{t("Details")}</Link>}>
              {o.sent > 0 ? (
                <dl className="space-y-3.5">
                  {way.map((w, i) => (
                    <div key={w.label}>
                      <div className="num flex items-baseline gap-2 text-[13px]">
                        <dt className="flex-1 text-muted">{w.label}</dt>
                        <dd className="font-semibold">{int(w.value)}</dd>
                        {i > 0 && <dd className="w-12 text-right text-muted">{i === 1 ? pct(w.value, o.sent) : pct(w.value, o.delivered, 0)}</dd>}
                      </div>
                      <div aria-hidden="true" className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-mist">
                        <div className="grow-in h-full rounded-full bg-blue" style={{ width: `${Math.min(100, (w.value / o.sent) * 100)}%` }} />
                      </div>
                    </div>
                  ))}
                </dl>
              ) : (
                <p className={soft}>{t("Nothing was sent in this period.")}</p>
              )}
              {health.sent > 0 &&
                (trouble.length ? (
                  trouble.map((x, i) => (
                    <p key={i} className="mt-4 flex gap-2.5 rounded-xl bg-stamp-soft px-3 py-2.5 text-[13px]">
                      <AlertTriangle size={15} aria-hidden="true" className="mt-0.5 shrink-0 text-stamp" />
                      <span>{x}</span>
                    </p>
                  ))
                ) : (
                  <p className="mt-4 flex items-center gap-2 text-[13px] text-muted">
                    <Check size={15} aria-hidden="true" className="shrink-0 text-leaf" /> {t("Few bounces and spam reports.")}
                  </p>
                ))}
            </Block>

            {ideas.length > 0 && (
              <Block title={t("Worth doing next")}>
                <ul className="space-y-4">
                  {ideas.map((i) => (
                    <li key={i.key}>
                      <p className="font-medium leading-snug">{i.title}</p>
                      <p className="mt-0.5 text-[13px] text-muted">{i.body}</p>
                      <Link href={i.href} className="group mt-1.5 inline-flex items-center gap-1 text-[13px] font-semibold text-blue hover:underline">
                        {i.action} <ChevronRight size={14} aria-hidden="true" className="nudge" />
                      </Link>
                    </li>
                  ))}
                </ul>
              </Block>
            )}

            {upcoming.length > 0 && (
              <Block title={t("Coming up")}>
                <ol>
                  {upcoming.map((u) => (
                    <Line key={`${u.kind}-${u.id}`} href={u.kind === "social" ? `/social/${u.id}` : `/campaigns/${u.id}`} name={u.kind === "social" ? t(u.name) : u.name} sub={t(u.detail)}>
                      <time dateTime={u.at.toISOString()} className="num shrink-0 text-xs text-muted">{when(u.at)}</time>
                    </Line>
                  ))}
                </ol>
              </Block>
            )}
          </div>
        </div>
      </div>
    );
  }
}
