import { Button, Meter, PageHeader, Panel, Stat } from "@/components/ui";
import { Legend, LineChart } from "@/components/charts";

// Lifecycle map: how recently (columns) and how often (rows) people buy.
const recency = ["Bought this month", "1 to 3 months ago", "3 to 6 months ago", "Over 6 months ago"];
const frequency = ["5+ orders", "3 to 4 orders", "2 orders", "1 order"];
const grid: { name: string; count: number; tone: string }[][] = [
  [
    { name: "Champions", count: 1120, tone: "bg-leaf text-white" },
    { name: "Loyal", count: 640, tone: "bg-leaf/70 text-white" },
    { name: "Slipping away", count: 212, tone: "bg-wheat text-ink" },
    { name: "Lost regulars", count: 148, tone: "bg-stamp text-white" },
  ],
  [
    { name: "Loyal", count: 980, tone: "bg-leaf/70 text-white" },
    { name: "Loyal", count: 1105, tone: "bg-leaf/45 text-ink" },
    { name: "Slipping away", count: 590, tone: "bg-wheat text-ink" },
    { name: "At risk", count: 402, tone: "bg-stamp/80 text-white" },
  ],
  [
    { name: "Promising", count: 760, tone: "bg-blue/70 text-white" },
    { name: "Needs a nudge", count: 1340, tone: "bg-blue/35 text-ink" },
    { name: "Needs a nudge", count: 1180, tone: "bg-wheat/60 text-ink" },
    { name: "At risk", count: 964, tone: "bg-stamp/60 text-white" },
  ],
  [
    { name: "New", count: 1412, tone: "bg-blue text-white" },
    { name: "One-timers", count: 2210, tone: "bg-blue/20 text-ink" },
    { name: "One-timers", count: 2890, tone: "bg-mist text-ink" },
    { name: "Gone quiet", count: 3105, tone: "bg-mist text-muted" },
  ],
];

const inboxPlacement = Array.from({ length: 30 }, (_, i) => 96.4 + Math.sin(i / 3) * 1.1 + (i > 21 ? 0.6 : 0));
const spamRate = Array.from({ length: 30 }, (_, i) => 91 + Math.sin(i / 2.2) * 0.7);

const providers = [
  { name: "Gmail", share: 52, inbox: 98.1 },
  { name: "Outlook and Hotmail", share: 19, inbox: 95.4 },
  { name: "Apple iCloud", share: 12, inbox: 99.0 },
  { name: "Yahoo", share: 7, inbox: 93.2 },
  { name: "Other", share: 10, inbox: 96.6 },
];

export default function Reports() {
  return (
    <>
      <PageHeader
        preview
        title="Reports"
        lead="Who your customers are, and whether your messages reach them."
        actions={<Button kind="quiet">Export CSV</Button>}
      />

      <Panel title="Customer lifecycle map" aside={<span className="text-xs text-muted">Click a square to make it a segment</span>} className="mb-5">
        <div className="overflow-x-auto">
          <div className="grid min-w-[680px] grid-cols-[110px_repeat(4,1fr)] gap-1.5">
            <span />
            {recency.map((r) => (
              <span key={r} className="pb-1 text-xs text-muted">
                {r}
              </span>
            ))}
            {grid.map((row, i) => (
              <div key={frequency[i]} className="contents">
                <span className="self-center text-xs text-muted">{frequency[i]}</span>
                {row.map((cell, j) => (
                  <button key={j} className={`rounded-lg px-3 py-3 text-left hover:brightness-95 ${cell.tone}`}>
                    <span className="block text-[13px] font-medium">{cell.name}</span>
                    <span className="num block font-display text-lg font-semibold">{cell.count.toLocaleString("en-IE")}</span>
                  </button>
                ))}
              </div>
            ))}
          </div>
        </div>
      </Panel>

      <div className="grid gap-5 lg:grid-cols-[1fr_360px]">
        <Panel
          title="Deliverability"
          aside={
            <Legend
              items={[
                { name: "Landed in inbox", color: "#1f8a5b" },
                { name: "Industry average", color: "#9aa6ba" },
              ]}
            />
          }
        >
          <div className="mb-5 grid grid-cols-2 gap-5 sm:grid-cols-4">
            <Stat label="Landed in inbox" value="97.2%" delta={0.8} />
            <Stat label="Bounced" value="0.41%" delta={-12} note="lower is better" />
            <Stat label="Marked as spam" value="0.03%" note="limit is 0.10%" />
            <Stat label="Unsubscribed" value="0.18%" delta={-5} />
          </div>
          <LineChart
            height={170}
            series={[
              { name: "Industry average", color: "#9aa6ba", values: spamRate.map((v) => v - 85) },
              { name: "Landed in inbox", color: "#1f8a5b", values: inboxPlacement.map((v) => v - 85), fill: true },
            ]}
            labels={["6 Nov", "13 Nov", "20 Nov", "27 Nov", "5 Dec"]}
          />
        </Panel>

        <Panel title="Inbox rate by mail provider">
          <ul className="space-y-4">
            {providers.map((p) => (
              <li key={p.name}>
                <div className="mb-1.5 flex items-baseline justify-between">
                  <span className="font-medium">{p.name}</span>
                  <span className="num text-[13px]">
                    <span className="font-semibold">{p.inbox}%</span> <span className="text-muted">of {p.share}% of list</span>
                  </span>
                </div>
                <Meter value={p.inbox} tone={p.inbox > 96 ? "leaf" : p.inbox > 94 ? "wheat" : "stamp"} />
              </li>
            ))}
          </ul>
          <p className="mt-5 rounded-lg bg-wheat-soft p-3 text-[13px]">
            <span className="font-semibold">Yahoo is lagging.</span> 1,740 Yahoo contacts have not opened in 120 days. Stop sending to them
            and the rate should recover.
          </p>
        </Panel>
      </div>
    </>
  );
}
