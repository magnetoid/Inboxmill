import { waitingRequests } from "@/lib/mcp/connection-requests";
import Link from "next/link";
import { Check } from "lucide-react";
import { count, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { campaigns as campaignsTable, contacts } from "@/db/schema";
import { Badge, PageHeader, Panel, td, th, type Tone } from "@/components/ui";
import { LineChart, Legend } from "@/components/charts";
import { Funnel } from "@/components/dashboard-charts";
import { listBoosts } from "@/lib/social/boosts";
import { reviewCounts, suggestedReviewReplies } from "@/lib/reviews/service";
import { suggestedReplies } from "@/lib/social/inbox";
import { listPosts } from "@/lib/social/posts";
import { requireUser } from "@/lib/session";
import { listCampaigns, type CampaignStatus } from "@/lib/campaigns/service";
import { listStats, overviewStats } from "@/lib/campaigns/stats";
import { getActiveProviderRow } from "@/lib/providers";
import { NewCampaignButton } from "./campaigns/list-client";
import { HomeSales, RANGES, type Range } from "./home-sales";
import { getFormat, getT } from "@/lib/i18n/server";
import { m } from "@/lib/i18n/translate";
import { titled } from "@/lib/page-title";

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

export default async function Home({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  const owner = await requireUser("view");
  const t = await getT();
  const f = await getFormat();
  const int = (n: number) => f.number(n);
  const pct = (part: number, whole: number) => (whole ? f.percent(part / whole) : "–");
  const shortDay = (iso: string) => f.dateWith(`${iso}T00:00:00Z`, { day: "numeric", month: "short", timeZone: "UTC" });
  const asked = Number((await searchParams).days);
  const days: Range = RANGES.find((d) => d === asked) ?? 30;
  const first = owner.name.split(/\s+/)[0];
  const [o, provider, [{ n: contactCount }], [{ n: startedCount }], latest] = await Promise.all([
    overviewStats(30),
    getActiveProviderRow(),
    db.select({ n: count() }).from(contacts),
    db.select({ n: count() }).from(campaignsTable).where(inArray(campaignsTable.status, ["sending", "paused", "sent"])),
    listCampaigns(),
  ]);
  const [{ n: subscribed }] = await db.select({ n: count() }).from(contacts).where(eq(contacts.status, "subscribed"));
  const top = latest.slice(0, 5);
  const stats = await listStats(top.map((c) => c.id));
  const started = startedCount > 0;
  const waiting = latest.filter((c) => c.status === "awaiting_approval").length;
  const requests = await waitingRequests();
  const socialWaiting = (await listPosts({ statuses: ["awaiting_approval"] })).length;
  const boostsWaiting = (await listBoosts()).filter((b) => b.boost.status === "awaiting_approval").length;
  const repliesWaiting = await suggestedReplies();
  const [{ pending: reviewsWaiting }, reviewAnswers] = await Promise.all([reviewCounts(), suggestedReviewReplies()]);

  const steps = [
    { done: !!provider, title: t("Connect a mail provider"), body: t("SMTP or Amazon SES. Nothing is sent until you do."), href: "/settings", action: t("Open Settings") },
    { done: contactCount > 0, title: t("Import contacts"), body: t("Upload a CSV file of people who agreed to hear from you."), href: "/audience/import", action: t("Import a CSV") },
    { done: started, title: t("Send a campaign"), body: t("Write it, send yourself a test, then send it to everyone or to a saved filter."), href: "/campaigns", action: t("Go to Campaigns") },
  ];
  const funnel = [
    { label: t("Sent"), value: o.sent, hint: m("emails") },
    { label: t("Delivered"), value: o.delivered, hint: m("<b>{pct}</b> of sent") },
    { label: t("Opened"), value: o.opened, hint: m("<b>{pct}</b> of delivered") },
    { label: t("Clicked"), value: o.clicked, hint: m("<b>{pct}</b> of opened") },
  ].map((s) => ({ ...s, display: int(s.value) }));
  const labelAt = [0, 7, 14, 21, 29].map((i) => shortDay(o.byDay[Math.min(i, o.byDay.length - 1)].day));

  return (
    <>
      <PageHeader
        title={first ? t("Hello, {name}", { name: first }) : t("Hello")}
        lead={
          started
            ? t("{sent, plural, one {{count} email} other {{count} emails}} sent in the last 30 days to an audience of {subscribed, plural, one {{people} subscribed contact} other {{people} subscribed contacts}}.", { sent: o.sent, count: int(o.sent), subscribed, people: int(subscribed) })
            : t("Three steps to your first campaign.")
        }
        actions={<NewCampaignButton />}
      />

      {requests > 0 && (
        <Link href="/settings" className="mb-5 flex items-center justify-between gap-3 rounded-2xl border border-wheat bg-wheat-soft px-5 py-3.5 text-[13.5px] hover:underline">
          <span className="font-semibold">{t("{n, plural, one {1 connection change waits} other {{count} connection changes wait}} for your approval", { n: requests, count: int(requests) })}</span>
          <span className="text-muted">{t("An agent asked. Nothing changes until you approve it in Settings.")}</span>
        </Link>
      )}

      {repliesWaiting > 0 && (
        <Link href="/social/inbox" className="mb-5 block rounded-2xl border border-wheat bg-wheat-soft px-5 py-3.5 text-[13.5px] font-semibold hover:underline">
          {t("{n, plural, one {1 suggested answer waits} other {{count} suggested answers wait}} for your approval", { n: repliesWaiting, count: int(repliesWaiting) })}
        </Link>
      )}
      {reviewsWaiting > 0 && (
        <Link href="/reviews" className="mb-5 block rounded-2xl border border-wheat bg-wheat-soft px-5 py-3.5 text-[13.5px] font-semibold hover:underline">
          {t("{n, plural, one {1 product review waits} other {{count} product reviews wait}} for your decision", { n: reviewsWaiting, count: int(reviewsWaiting) })}
        </Link>
      )}
      {reviewAnswers > 0 && (
        <Link href="/reviews?answers=waiting" className="mb-5 block rounded-2xl border border-wheat bg-wheat-soft px-5 py-3.5 text-[13.5px] font-semibold hover:underline">
          {t("{n, plural, one {1 suggested answer to a review waits} other {{count} suggested answers to reviews wait}} for your approval", { n: reviewAnswers, count: int(reviewAnswers) })}
        </Link>
      )}
      {boostsWaiting > 0 && (
        <Link href="/social/boosts" className="mb-5 block rounded-2xl border border-wheat bg-wheat-soft px-5 py-3.5 text-[13.5px] font-semibold hover:underline">
          {t("{n, plural, one {1 boost waits} other {{count} boosts wait}} for your approval", { n: boostsWaiting, count: int(boostsWaiting) })}
        </Link>
      )}
      {socialWaiting > 0 && (
        <Link href="/social?status=approval" className="mb-5 flex items-center justify-between gap-3 rounded-2xl border border-wheat bg-wheat-soft px-5 py-3.5 text-[13.5px] hover:underline">
          <span className="font-semibold">{t("{n, plural, one {1 social post waits} other {{count} social posts wait}} for your approval", { n: socialWaiting, count: int(socialWaiting) })}</span>
          <span className="text-muted">{t("An agent asked to post. Nothing goes out until you approve.")}</span>
        </Link>
      )}

      {waiting > 0 && (
        <Link href="/campaigns?status=approval" className="mb-5 flex items-center justify-between gap-3 rounded-2xl border border-wheat bg-wheat-soft px-5 py-3.5 text-[13.5px] hover:underline">
          <span className="font-semibold">{t("{n, plural, one {1 campaign waits} other {{count} campaigns wait}} for your approval", { n: waiting, count: int(waiting) })}</span>
          <span className="text-muted">{t("An agent asked to send. Nothing goes out until you approve.")}</span>
        </Link>
      )}

      {!started && (
        <Panel title={t("Get started")} className="mb-5" flush>
          <ol className="mt-2 divide-y divide-line">
            {steps.map((s, i) => (
              <li key={s.title} className="flex flex-wrap items-center gap-4 px-5 py-4">
                <span
                  className={`grid h-8 w-8 shrink-0 place-items-center rounded-full text-[13px] font-semibold ${s.done ? "bg-leaf text-white" : "border border-line text-muted"}`}
                  aria-label={s.done ? t("Done") : t("Step {n}", { n: i + 1 })}
                >
                  {s.done ? <Check size={16} /> : i + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <p className={`font-semibold ${s.done ? "text-muted line-through" : ""}`}>{s.title}</p>
                  <p className="text-[13px] text-muted">{s.body}</p>
                </div>
                {!s.done && (
                  <Link href={s.href} className="inline-flex h-9 items-center rounded-lg border border-line bg-surface px-3.5 text-[13px] font-semibold hover:bg-mist">
                    {s.action}
                  </Link>
                )}
              </li>
            ))}
          </ol>
        </Panel>
      )}

      {started && (
        <>
          <Panel title={t("From sent to clicked")} aside={<span className="text-xs text-muted">{t("Email, last 30 days")}</span>} className="mb-5">
            {o.sent > 0 ? <Funnel steps={funnel} /> : <p className="text-[13px] text-muted">{t("Nothing was sent in the last 30 days.")}</p>}
          </Panel>

          <div className="mb-5 grid gap-5 xl:grid-cols-[1fr_1fr]">
            <Panel
              title={t("Email activity")}
              aside={<Legend items={[{ name: t("Sent"), color: "#b4bfd0" }, { name: t("Opened"), color: "#2347e6" }, { name: t("Clicked"), color: "#e9a93a" }]} />}
            >
              {o.sent + o.opened + o.clicked > 0 ? (
                <LineChart
                  labels={labelAt}
                  series={[
                    { name: t("Sent"), color: "#b4bfd0", values: o.byDay.map((d) => d.sent) },
                    { name: t("Opened"), color: "#2347e6", values: o.byDay.map((d) => d.opened), fill: true },
                    { name: t("Clicked"), color: "#e9a93a", values: o.byDay.map((d) => d.clicked) },
                  ]}
                />
              ) : (
                <p className="text-[13px] text-muted">{t("Nothing was sent in the last 30 days.")}</p>
              )}
              <p className="mt-3 text-xs text-muted">{t("Per day, in UTC. Opens include automatic opens by some mail apps.")}</p>
            </Panel>

            <Panel title={t("Latest campaigns")} aside={<Link href="/campaigns" className="text-[13px] font-semibold text-blue hover:underline">{t("All campaigns")}</Link>} flush>
              <table className="mt-2 w-full">
                <thead>
                  <tr className="border-y border-line bg-mist/50">
                    <th className={th}>{t("Campaign")}</th>
                    <th className={th}>{t("Status")}</th>
                    <th className={`${th} text-right`}>{t("Opened")}</th>
                    <th className={`${th} text-right`}>{t("Clicked")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {top.map((c) => {
                    const [label, tone] = statusLabel[c.status];
                    const st = stats.get(c.id)!;
                    return (
                      <tr key={c.id} className="hover:bg-mist/40">
                        <td className={td}>
                          <Link href={c.status === "draft" ? `/campaigns/${c.id}/edit` : `/campaigns/${c.id}`} className="font-medium hover:text-blue">
                            {c.name}
                          </Link>
                          <p className="num text-xs text-muted">{st.recipients ? t("{n, plural, one {{count} recipient} other {{count} recipients}}", { n: st.recipients, count: int(st.recipients) }) : t("Not sent yet")}</p>
                        </td>
                        <td className={td}><Badge tone={tone}>{t(label)}</Badge></td>
                        <td className={`${td} num text-right`}>{pct(st.opened, st.delivered)}</td>
                        <td className={`${td} num text-right`}>{pct(st.clicked, st.delivered)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </Panel>
          </div>
        </>
      )}

      <HomeSales days={days} />
    </>
  );
}
