import Link from "next/link";
import { Plus, Sparkles } from "lucide-react";
import { Badge, Button, PageHeader, Panel, Stat, td, th } from "@/components/ui";
import { Legend, LineChart, MillStream, Spark } from "@/components/charts";
import { campaigns, eur, flows, int, millRevenue, storeRevenue, stream, suggestions } from "@/lib/data";

export default function Home() {
  const mill = millRevenue.reduce((a, b) => a + b, 0);
  const store = storeRevenue.reduce((a, b) => a + b, 0);
  const liveFlows = flows.filter((f) => f.status === "Live");

  return (
    <>
      <PageHeader
        title="Good afternoon, Marko"
        lead={`Inboxmill brought in ${eur(mill)} of your ${eur(store)} in sales over the last 30 days.`}
        actions={
          <>
            <Button kind="quiet">Last 30 days</Button>
            <Button>
              <Plus size={15} /> New campaign
            </Button>
          </>
        }
      />

      <Panel title="From message to order" aside={<span className="text-xs text-muted">All channels, last 30 days</span>} className="mb-5">
        <MillStream steps={stream} />
      </Panel>

      <div className="mb-5 grid gap-5 lg:grid-cols-[1fr_340px]">
        <Panel
          title="Sales"
          aside={
            <Legend
              items={[
                { name: "Whole store", color: "#9aa6ba" },
                { name: "From Inboxmill", color: "#2347e6" },
              ]}
            />
          }
        >
          <div className="mb-5 grid grid-cols-2 gap-5 sm:grid-cols-4">
            <Stat label="From Inboxmill" value={eur(mill)} delta={18} note="vs. previous" />
            <Stat label="Share of sales" value={`${((mill / store) * 100).toFixed(0)}%`} delta={4} />
            <Stat label="From campaigns" value={eur(mill * 0.41)} delta={9} />
            <Stat label="From flows" value={eur(mill * 0.59)} delta={24} />
          </div>
          <LineChart
            series={[
              { name: "Whole store", color: "#9aa6ba", values: storeRevenue },
              { name: "From Inboxmill", color: "#2347e6", values: millRevenue, fill: true },
            ]}
            labels={["6 Nov", "13 Nov", "20 Nov", "27 Nov", "5 Dec"]}
          />
        </Panel>

        <Panel
          title="Copilot suggests"
          aside={<Sparkles size={16} className="text-wheat" />}
          flush
        >
          <ul className="mt-2 divide-y divide-line">
            {suggestions.map((s) => (
              <li key={s.title} className="px-5 py-3.5">
                <p className="font-semibold">{s.title}</p>
                <p className="mt-0.5 text-[13px] text-muted">{s.body}</p>
                <div className="mt-2 flex items-center justify-between gap-2">
                  <Link href="/copilot" className="text-[13px] font-semibold text-blue hover:underline">
                    {s.action}
                  </Link>
                  <Badge tone="wheat">{s.gain}</Badge>
                </div>
              </li>
            ))}
          </ul>
        </Panel>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Panel title="Flows earning right now" aside={<Link href="/flows" className="text-[13px] font-semibold text-blue hover:underline">All flows</Link>} flush>
          <table className="mt-2 w-full">
            <thead>
              <tr className="border-b border-line">
                <th className={th}>Flow</th>
                <th className={`${th} text-right`}>Ordered</th>
                <th className={`${th} text-right`}>Sales</th>
                <th className={`${th} hidden sm:table-cell`}>8 weeks</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {liveFlows.map((f) => (
                <tr key={f.id}>
                  <td className={td}>
                    <p className="font-medium">{f.name}</p>
                    <p className="text-xs text-muted">{f.steps}</p>
                  </td>
                  <td className={`${td} num text-right`}>{f.placedOrder}%</td>
                  <td className={`${td} num text-right font-medium`}>{eur(f.revenue)}</td>
                  <td className={`${td} hidden sm:table-cell`}>
                    <Spark values={f.trend} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>

        <Panel title="Latest campaigns" aside={<Link href="/campaigns" className="text-[13px] font-semibold text-blue hover:underline">All campaigns</Link>} flush>
          <table className="mt-2 w-full">
            <thead>
              <tr className="border-b border-line">
                <th className={th}>Campaign</th>
                <th className={`${th} text-right`}>Sent</th>
                <th className={`${th} text-right`}>Clicked</th>
                <th className={`${th} text-right`}>Sales</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {campaigns
                .filter((c) => c.status === "Sent")
                .slice(0, 4)
                .map((c) => (
                  <tr key={c.name}>
                    <td className={td}>
                      <p className="font-medium">{c.name}</p>
                      <p className="text-xs text-muted">
                        {c.channel}, {c.when}
                      </p>
                    </td>
                    <td className={`${td} num text-right`}>{int(c.sent)}</td>
                    <td className={`${td} num text-right`}>{c.click}%</td>
                    <td className={`${td} num text-right font-medium`}>{eur(c.revenue)}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </Panel>
      </div>
    </>
  );
}
