"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowRight, CalendarClock, Check, Plus, Sparkles } from "lucide-react";
import { Badge, Button, Delta, PageHeader, Panel, td, th, type Tone } from "@/components/ui";
import { Spark } from "@/components/charts";
import { useOwner } from "@/components/shell";
import { Funnel, GrowthBars, RevenueChart, Ring } from "@/components/dashboard-charts";
import { campaigns, channelsSplit, daily, dayLabels, eur, flows, int, suggestions, upcoming, weeklyGrowth } from "@/lib/data";

const ranges = [
  { label: "7 days", days: 7 },
  { label: "30 days", days: 30 },
  { label: "90 days", days: 90 },
] as const;

const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
const change = (now: number, before: number) => Math.round(((now - before) / before) * 1000) / 10;
const statusTone: Record<string, Tone> = { Sent: "leaf", Sending: "blue", Scheduled: "wheat", Draft: "grey" };

function Kpi({ label, value, delta, trend, note }: { label: string; value: string; delta: number; trend: number[]; note: string }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-4 shadow-[0_1px_2px_rgba(20,33,61,0.04)]">
      <p className="text-[13px] text-muted">{label}</p>
      <div className="mt-1.5 flex items-end justify-between gap-2">
        <p className="num font-display text-[26px] font-semibold leading-none tracking-tight">{value}</p>
        <Spark values={trend} color={delta >= 0 ? "#2347e6" : "#d8452f"} />
      </div>
      <p className="mt-2.5 flex items-center gap-1.5 text-xs text-muted">
        <Delta value={delta} /> {note}
      </p>
    </div>
  );
}

export default function Home() {
  const [days, setDays] = useState<number>(30);
  const owner = useOwner();
  const first = owner.name.split(/\s+/)[0];
  const last = <T,>(a: T[]) => a.slice(-days);
  const prev = <T,>(a: T[]) => a.slice(-days * 2, -days);

  const mill = daily.flows.map((v, i) => v + daily.campaigns[i]);
  const millNow = sum(last(mill));
  const millPrev = sum(prev(mill));
  const storeNow = sum(last(daily.store));
  const ordersNow = sum(last(daily.orders));
  const recipientsNow = sum(last(daily.recipients));
  const rprNow = millNow / recipientsNow;
  const rprPrev = millPrev / sum(prev(daily.recipients));
  const subsNow = daily.subscribers.at(-1)!;
  const subsPrev = daily.subscribers.at(-1 - days)!;
  const thin = (a: number[]) => a.filter((_, i) => i % Math.ceil(a.length / 14) === 0);

  // funnel scaled to the chosen range from the 30-day base
  const k = days / 30;
  const funnel = [
    { label: "Sent", value: 184200 * k, hint: "messages" },
    { label: "Delivered", value: 181990 * k, hint: "of sent" },
    { label: "Opened", value: 83700 * k, hint: "of delivered" },
    { label: "Clicked", value: 9870 * k, hint: "of opened" },
    { label: "Ordered", value: ordersNow, hint: "of clicked" },
  ].map((s) => ({ ...s, value: Math.round(s.value), display: int(Math.round(s.value)) }));

  return (
    <>
      <PageHeader
        title={first ? `Hello, ${first}` : "Hello"}
        lead={`Inboxmill brought in ${eur(millNow)} of your ${eur(storeNow)} in sales over the last ${days} days.`}
        actions={
          <>
            <div className="flex rounded-lg border border-line bg-surface p-0.5" role="group" aria-label="Period">
              {ranges.map((r) => (
                <button
                  key={r.days}
                  onClick={() => setDays(r.days)}
                  aria-pressed={days === r.days}
                  className={`rounded-md px-3 py-1.5 text-[13px] font-medium ${days === r.days ? "bg-ink text-white" : "text-muted hover:text-ink"}`}
                >
                  {r.label}
                </button>
              ))}
            </div>
            <Button>
              <Plus size={15} /> New campaign
            </Button>
          </>
        }
      />

      <div className="mb-5 grid grid-cols-2 gap-4 xl:grid-cols-4">
        <Kpi label="Sales from Inboxmill" value={eur(millNow)} delta={change(millNow, millPrev)} trend={thin(last(mill))} note="vs. previous period" />
        <Kpi label="Orders from messages" value={int(ordersNow)} delta={change(ordersNow, sum(prev(daily.orders)))} trend={thin(last(daily.orders))} note="vs. previous period" />
        <Kpi label="Earned per message sent" value={`€${rprNow.toFixed(2)}`} delta={change(rprNow, rprPrev)} trend={thin(last(mill).map((v, i) => v / last(daily.recipients)[i]))} note="vs. previous period" />
        <Kpi label="Subscribers" value={int(subsNow)} delta={change(subsNow, subsPrev)} trend={thin(last(daily.subscribers))} note={`${int(subsNow - subsPrev)} more than before`} />
      </div>

      <div className="mb-5 grid gap-5 xl:grid-cols-[1fr_340px]">
        <Panel
          title="Sales"
          aside={
            <div className="flex gap-4 text-xs text-muted">
              <span className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-[#b4bfd0]" /> Whole store
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-blue" /> From Inboxmill
              </span>
            </div>
          }
        >
          <RevenueChart labels={last(dayLabels)} store={last(daily.store)} mill={last(mill)} />
        </Panel>

        <Panel title="Where the sales came from">
          <div className="flex h-2.5 overflow-hidden rounded-full" aria-hidden="true">
            {channelsSplit.map((c) => (
              <span key={c.name} style={{ width: `${c.share * 100}%`, background: c.color }} className="border-r-2 border-surface last:border-0" />
            ))}
          </div>
          <ul className="mt-4 divide-y divide-line">
            {channelsSplit.map((c) => (
              <li key={c.name} className="flex items-center justify-between py-2.5">
                <span className="flex items-center gap-2.5">
                  <span className="h-2.5 w-2.5 rounded-[3px]" style={{ background: c.color }} />
                  {c.name}
                </span>
                <span className="num flex items-baseline gap-3">
                  <span className="font-semibold">{eur(millNow * c.share)}</span>
                  <span className="w-9 text-right text-xs text-muted">{Math.round(c.share * 100)}%</span>
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-3 rounded-lg bg-mist px-3 py-2.5 text-[13px] text-muted">
            Flows earn <span className="font-semibold text-ink">€{((millNow * 0.47) / (recipientsNow * 0.08)).toFixed(2)}</span> per message, about 9 times more than
            campaigns.
          </p>
        </Panel>
      </div>

      <Panel title="From message to order" aside={<span className="text-xs text-muted">All channels, last {days} days</span>} className="mb-5">
        <Funnel steps={funnel} />
      </Panel>

      <div className="mb-5 grid gap-5 xl:grid-cols-[1fr_1fr_340px]">
        <Panel title="Top flows" aside={<Link href="/flows" className="text-[13px] font-semibold text-blue hover:underline">All flows</Link>} flush>
          <table className="mt-2 w-full">
            <thead>
              <tr className="border-y border-line bg-mist/50">
                <th className={th}>Flow</th>
                <th className={`${th} text-right`}>Ordered</th>
                <th className={`${th} text-right`}>Sales</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {flows
                .filter((f) => f.revenue > 0)
                .map((f) => (
                  <tr key={f.id} className="hover:bg-mist/40">
                    <td className={td}>
                      <p className="flex items-center gap-2 font-medium">
                        {f.name}
                        {f.status !== "Live" && <Badge tone="wheat">{f.status}</Badge>}
                      </p>
                      <p className="text-xs text-muted">{f.steps}</p>
                    </td>
                    <td className={`${td} num text-right`}>{f.placedOrder}%</td>
                    <td className={`${td} num text-right font-semibold`}>{eur(f.revenue * k)}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </Panel>

        <Panel title="Latest campaigns" aside={<Link href="/campaigns" className="text-[13px] font-semibold text-blue hover:underline">All campaigns</Link>} flush>
          <table className="mt-2 w-full">
            <thead>
              <tr className="border-y border-line bg-mist/50">
                <th className={th}>Campaign</th>
                <th className={th}>Status</th>
                <th className={`${th} text-right`}>Sales</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {campaigns.slice(0, 5).map((c) => (
                <tr key={c.name} className="hover:bg-mist/40">
                  <td className={td}>
                    <p className="font-medium">{c.name}</p>
                    <p className="text-xs text-muted">
                      {c.channel}, {c.when}
                    </p>
                  </td>
                  <td className={td}>
                    <Badge tone={statusTone[c.status]}>{c.status}</Badge>
                  </td>
                  <td className={`${td} num text-right font-semibold`}>{c.revenue ? eur(c.revenue) : "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>

        <section className="rounded-xl bg-ink p-5 text-white">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-base font-semibold">Copilot suggests</h2>
            <Sparkles size={16} className="text-wheat" />
          </div>
          <ul className="mt-3 space-y-3">
            {suggestions.map((s) => (
              <li key={s.title} className="rounded-lg bg-white/7 p-3">
                <p className="font-semibold leading-snug">{s.title}</p>
                <p className="mt-1 text-[13px] text-white/65">{s.body}</p>
                <p className="mt-2 text-xs font-semibold text-wheat">Worth {s.gain}</p>
                <Link href="/copilot" className="mt-2 inline-flex items-center gap-1 rounded-md bg-white/10 px-2.5 py-1.5 text-[13px] font-semibold text-white hover:bg-white/18">
                  {s.action} <ArrowRight size={13} className="shrink-0" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <div className="grid gap-5 xl:grid-cols-3">
        <Panel
          title="Audience growth"
          aside={
            <div className="flex gap-3 text-xs text-muted">
              <span className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-[2px] bg-blue" /> Joined
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-[2px] bg-stamp/55" /> Left
              </span>
            </div>
          }
        >
          <GrowthBars weeks={weeklyGrowth} />
        </Panel>

        <Panel title="Sending health" aside={<Link href="/reports" className="text-[13px] font-semibold text-blue hover:underline">Details</Link>}>
          <div className="flex items-center gap-5">
            <Ring value={97} label="Sending health score" />
            <ul className="flex-1 space-y-2 text-[13px]">
              {[
                ["Landed in inbox", "97.2%"],
                ["Bounced", "0.41%"],
                ["Marked as spam", "0.03%"],
              ].map(([l, v]) => (
                <li key={l} className="flex items-center justify-between">
                  <span className="flex items-center gap-2 text-muted">
                    <Check size={14} className="text-leaf" /> {l}
                  </span>
                  <span className="num font-semibold">{v}</span>
                </li>
              ))}
            </ul>
          </div>
          <p className="mt-4 rounded-lg bg-wheat-soft px-3 py-2.5 text-[13px]">
            <span className="font-semibold">Yahoo is lagging at 93.2%.</span> Stop sending to 1,740 contacts who have not opened in 120 days.
          </p>
        </Panel>

        <Panel title="Coming up" aside={<CalendarClock size={16} className="text-muted" />} flush>
          <ol className="mt-2 divide-y divide-line">
            {upcoming.map((u) => (
              <li key={u.name} className="flex items-start gap-3 px-5 py-3">
                <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${{ blue: "bg-blue", wheat: "bg-wheat", leaf: "bg-leaf", stamp: "bg-stamp", grey: "bg-muted" }[u.tone]}`} />
                <div className="min-w-0">
                  <p className="font-medium">{u.name}</p>
                  <p className="text-xs text-muted">{u.detail}</p>
                </div>
                <span className="num ml-auto shrink-0 text-xs text-muted">{u.when}</span>
              </li>
            ))}
          </ol>
        </Panel>
      </div>
    </>
  );
}
