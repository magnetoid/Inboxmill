import Link from "next/link";
import { Suspense } from "react";
import { PageHeader, Panel, Stat, td, th } from "@/components/ui";
import { Legend, LineChart, MillStream } from "@/components/charts";
import { requireUser } from "@/lib/session";
import { cohorts, report } from "@/lib/reports";
import { platformLabel } from "@/lib/social/platforms";
import { socialReport } from "@/lib/social/metrics";
import { zernioConnection } from "@/lib/social/zernio";
import { money } from "@/lib/shop/stats";
import { getShop } from "@/lib/shop/connection";
import { predictionCounts } from "@/lib/predictions/compute";

const int = (n: number) => n.toLocaleString("en-IE");
const pct = (part: number, whole: number) => (whole ? `${((part / whole) * 100).toFixed(1)}%` : "–");
const shortDay = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IE", { day: "numeric", month: "short", timeZone: "UTC" });

export default async function Reports({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  await requireUser("view");
  const days = (await searchParams).days === "90" ? 90 : 30;
  const [r, shop, risk, social, zernio] = await Promise.all([report(days), getShop(), predictionCounts(), socialReport(days), zernioConnection()]);
  const predicted = risk.low + risk.medium + risk.high;
  const last = r.daily.length - 1;
  const labels = [0, 0.25, 0.5, 0.75, 1].map((f) => shortDay(r.daily[Math.round(f * last)].day));
  const tab = (d: number) =>
    `rounded-lg px-3 py-1.5 text-[13px] font-medium ${d === days ? "bg-ink text-white" : "border border-line text-muted hover:text-ink"}`;

  return (
    <>
      <PageHeader
        title="Reports"
        lead={`What you sent in the last ${days} days, and what came of it.`}
        actions={
          <nav aria-label="Period" className="flex gap-1.5">
            <Link href="/reports" className={tab(30)} aria-current={days === 30 ? "page" : undefined}>
              30 days
            </Link>
            <Link href="/reports?days=90" className={tab(90)} aria-current={days === 90 ? "page" : undefined}>
              90 days
            </Link>
          </nav>
        }
      />

      <Panel title="Email" className="mb-5" aside={<Legend items={[{ name: "Sent", color: "#9aa6ba" }, { name: "Opened", color: "#2347e6" }, { name: "Clicked", color: "#1f8a5b" }]} />}>
        <div className="mb-5 grid grid-cols-2 gap-5 sm:grid-cols-3 lg:grid-cols-6">
          <Stat label="Sent" value={int(r.sent)} />
          <Stat label="Opened" value={int(r.opened)} note={`${pct(r.opened, r.delivered)} of delivered`} />
          <Stat label="Clicked" value={int(r.clicked)} note={`${pct(r.clicked, r.delivered)} of delivered`} />
          <Stat label="Bounced" value={int(r.bounced)} note={`${pct(r.bounced, r.sent)} of sent`} />
          <Stat label="Unsubscribed" value={int(r.unsubscribed)} />
          <Stat label="New subscribers" value={int(r.newSubscribers)} />
        </div>
        {r.sent > 0 ? (
          <LineChart
            height={180}
            series={[
              { name: "Sent", color: "#9aa6ba", values: r.daily.map((d) => d.sent) },
              { name: "Opened", color: "#2347e6", values: r.daily.map((d) => d.opened), fill: true },
              { name: "Clicked", color: "#1f8a5b", values: r.daily.map((d) => d.clicked) },
            ]}
            labels={labels}
          />
        ) : (
          <p className="text-[13.5px] text-muted">Nothing was sent in this period.</p>
        )}
      </Panel>

      {r.funnel.sent > 0 && (
        <Panel title={shop ? "From sent to ordered" : "From sent to clicked"} className="mb-5">
          <MillStream
            steps={[
              { label: "Sent", value: r.funnel.sent, display: int(r.funnel.sent) },
              { label: "Delivered", value: r.funnel.delivered, display: int(r.funnel.delivered) },
              { label: "Opened", value: r.funnel.opened, display: int(r.funnel.opened) },
              { label: "Clicked", value: r.funnel.clicked, display: int(r.funnel.clicked) },
              ...(shop ? [{ label: "Ordered", value: r.funnel.ordered, display: int(r.funnel.ordered) }] : []),
            ]}
          />
          <p className="mt-3 text-[13px] text-muted">The emails that went out in these {days} days, and what happened to them since. A click counts as an open too, because some mail apps hide opens.</p>
        </Panel>
      )}

      <div className="mb-5 grid gap-5 lg:grid-cols-2">
        <Panel title="Sales from email">
          {shop ? (
            <>
              <div className="grid grid-cols-2 gap-5">
                <Stat label="Revenue" value={money(r.revenueCents, r.currency)} />
                <Stat label="Orders" value={int(r.orders)} />
              </div>
              <p className="mt-4 text-[13px] text-muted">An order counts when it was placed within 5 days after a click in one of your emails.</p>
            </>
          ) : (
            <p className="text-[13.5px] text-muted">
              Connect your shop in <Link href="/settings" className="underline">Settings</Link> to see what your emails sell.
            </p>
          )}
        </Panel>
        <Panel title="Other channels">
          <div className="grid grid-cols-3 gap-5">
            <Stat label="SMS" value={int(r.texts.sms)} />
            <Stat label="WhatsApp" value={int(r.texts.whatsapp)} />
            <Stat label="Browser notifications" value={int(r.texts.push)} />
          </div>
          <p className="mt-4 text-[13px] text-muted">Messages sent by your flows and campaigns.</p>
        </Panel>
      </div>

      {shop && (
        <Suspense fallback={null}>
          <Cohorts />
        </Suspense>
      )}

      {predicted > 0 && (
        <Panel title="Customers at risk" className="mb-5">
          <div className="grid grid-cols-3 gap-5">
            <Stat label="Ordering as usual" value={int(risk.low)} />
            <Stat label="Later than usual" value={int(risk.medium)} />
            <Stat label="Probably lost" value={int(risk.high)} note="three times later than usual, or more" />
          </div>
          <p className="mt-4 text-[13px] text-muted">
            Worked out from each customer&apos;s order history. In <Link href="/audience" className="underline">Audience</Link>, filter on risk to write to one of these groups.
          </p>
        </Panel>
      )}

      {(zernio || social.posts > 0) && (
        <Panel title="Social" className="mb-5">
          <div className="grid grid-cols-2 gap-5 sm:grid-cols-4">
            <Stat label="Posts on channels" value={int(social.posts)} />
            <Stat label="Views" value={int(social.views)} />
            <Stat label="Reactions and comments" value={int(social.engagement)} />
            <Stat label="Clicks" value={int(social.clicks)} />
          </div>
          {typeof zernio?.state.metricsOff === "string" && <p className="mt-4 text-[13px] text-muted">{zernio.state.metricsOff}</p>}
          {social.channels.length > 0 && (
            <div className="mt-5 overflow-x-auto">
              <table className="w-full text-[13.5px]">
                <thead>
                  <tr className="border-b border-line">
                    <th className={th}>Channel</th>
                    <th className={`${th} text-right`}>Followers</th>
                    <th className={`${th} text-right`}>Gained</th>
                    <th className={`${th} text-right`}>Posts</th>
                    <th className={`${th} text-right`}>Views</th>
                    <th className={`${th} text-right`}>Reactions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {social.channels.map((c) => (
                    <tr key={c.id}>
                      <td className={td}>{platformLabel(c.platform)}: {c.name}</td>
                      <td className={`${td} num text-right`}>{c.followers === null ? "–" : int(c.followers)}</td>
                      <td className={`${td} num text-right`}>{c.gained === null ? "–" : int(c.gained)}</td>
                      <td className={`${td} num text-right`}>{int(c.posts)}</td>
                      <td className={`${td} num text-right`}>{int(c.views)}</td>
                      <td className={`${td} num text-right`}>{int(c.engagement)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      <Panel title="What worked best" flush>
        {r.top.length ? (
          <div className="overflow-x-auto">
            <table className="w-full text-[13.5px]">
              <thead>
                <tr className="border-b border-line">
                  <th className={th}>Email</th>
                  <th className={`${th} text-right`}>Sent</th>
                  <th className={`${th} text-right`}>Opened</th>
                  <th className={`${th} text-right`}>Clicked</th>
                  <th className={`${th} text-right`}>Orders</th>
                  <th className={`${th} text-right`}>Revenue</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {r.top.map((c) => (
                  <tr key={c.id}>
                    <td className={td}>
                      <Link href={`/campaigns/${c.id}`} className="font-medium hover:underline">
                        {c.name}
                      </Link>
                      {c.flow && <span className="ml-2 text-xs text-muted">in a flow</span>}
                    </td>
                    <td className={`${td} num text-right`}>{int(c.sent)}</td>
                    <td className={`${td} num text-right`}>{pct(c.opened, c.sent)}</td>
                    <td className={`${td} num text-right`}>{pct(c.clicked, c.sent)}</td>
                    <td className={`${td} num text-right`}>{int(c.orders)}</td>
                    <td className={`${td} num text-right`}>{money(c.revenueCents, r.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="px-5 py-6 text-[13.5px] text-muted">No emails went out in this period. Send a campaign or turn on a flow to see it here.</p>
        )}
      </Panel>
    </>
  );
}

const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-IE", { month: "short", year: "numeric", timeZone: "UTC" });

/** New customers by month, and the share of them who ordered in each month after. The darker, the more came back. */
async function Cohorts() {
  const months = await cohorts();
  if (!months.length) return null;
  const most = Math.max(0, ...months.flatMap((c) => c.later.map((n) => n / c.buyers)));
  const columns = Math.max(0, ...months.map((c) => c.later.length));
  return (
    <Panel title="Do new customers come back?" className="mb-5" flush>
      <div className="mt-2 overflow-x-auto" tabIndex={0} role="region" aria-label="New customers by month">
        <table className="w-full text-[13px]">
          <thead>
            <tr className="border-y border-line bg-mist/50">
              <th scope="col" className={th}>First order in</th>
              <th scope="col" className={`${th} text-right`}>New customers</th>
              <th scope="col" className={`${th} text-right`}>Came back</th>
              {Array.from({ length: columns }, (_, i) => (
                <th key={i} scope="col" className="whitespace-nowrap px-2 py-2.5 text-center text-xs font-medium text-muted">
                  <span className="sr-only">Ordered in month </span>+{i + 1}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {months.map((c) => (
              <tr key={c.month}>
                <th scope="row" className={`${td} whitespace-nowrap text-left font-medium`}>{monthName(c.month)}</th>
                <td className={`${td} num text-right`}>{int(c.buyers)}</td>
                <td className={`${td} num text-right font-semibold`}>{pct(c.again, c.buyers)}</td>
                {Array.from({ length: columns }, (_, i) => {
                  const n = c.later[i];
                  if (n === undefined) return <td key={i} />;
                  const strength = most ? n / c.buyers / most : 0;
                  return (
                    <td key={i} title={`${int(n)} of ${int(c.buyers)}`} className="num px-2 py-3 text-center" style={{ background: n ? `rgb(35 71 230 / ${(0.08 + strength * 0.77).toFixed(2)})` : undefined, color: strength > 0.55 ? "#fff" : undefined }}>
                      {n ? `${Math.round((n / c.buyers) * 100)}%` : <span className="text-muted">0%</span>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="px-5 py-4 text-[13px] text-muted">“+1” is the month after the first order. “Came back” is everyone who ordered a second time, at any moment since. The current month is not over yet. A first order is the first one in the orders Inboxmill has from your shop.</p>
    </Panel>
  );
}
