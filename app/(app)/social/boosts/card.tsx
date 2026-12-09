import type { ReactNode } from "react";
import { Badge, type Tone } from "@/components/ui";
import { boostHash, GOALS, type Boost } from "@/lib/social/boosts";
import { money } from "@/lib/shop/stats";
import { ConfirmBoost, StopBoost } from "./boost-buttons";

const STATUS: Record<string, [string, Tone]> = { checked: ["Not started", "grey"], awaiting_approval: ["Waits for your approval", "wheat"], starting: ["Starting", "blue"], running: ["Running", "leaf"], stopped: ["Stopped", "grey"], ended: ["Ended", "grey"], failed: ["Failed", "stamp"], unconfirmed: ["Not confirmed", "stamp"], declined: ["Not used", "grey"] };

/** One boost, with every figure the owner agrees to. */
export function BoostCard({ boost: b, title }: { boost: Boost; title?: ReactNode }) {
  const most = money(b.budgetCents, b.currency);
  const rows: [string, string][] = [
    ["The most it can cost", `${most} in all, over ${b.days} ${b.days === 1 ? "day" : "days"}`],
    ["Paid from", `${b.adAccountName} (${b.adAccountId})`],
    ["Goal", GOALS[b.goal] ?? b.goal],
    ["Link", b.linkUrl],
    ["Shown to", `People aged ${b.ageMin} to ${b.ageMax === 65 ? "65 and over" : b.ageMax} in ${b.countries.join(", ")}`],
    ["Named as payer", b.payer],
    ...(b.spentCents !== null ? ([["Spent so far", money(b.spentCents, b.currency)]] as [string, string][]) : []),
    ...Object.entries(b.results ?? {}).map(([k, v]): [string, string] => [k[0].toUpperCase() + k.slice(1), v.toLocaleString("en-IE")]),
  ];
  const [label, tone] = STATUS[b.status] ?? [b.status, "grey" as Tone];
  const waits = b.status === "checked" || b.status === "awaiting_approval";
  return (
    <section aria-label="Boost" className="rounded-xl border border-line bg-surface p-5">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="min-w-0 truncate font-display text-base font-semibold">{title ?? "Boost"}</h2>
        <Badge tone={tone}>{label}</Badge>
      </div>
      {b.status === "awaiting_approval" && <p className="mb-3 text-[13.5px]">An agent suggests this boost. No money is spent until you start it.</p>}
      <dl className="grid gap-x-4 gap-y-1.5 text-[13.5px] sm:grid-cols-[170px_1fr]">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted">{k}</dt>
            <dd className="break-words">{v}</dd>
          </div>
        ))}
      </dl>
      {b.error && <p className="mt-3 text-[13px] text-stamp">{b.error}</p>}
      {waits && <ConfirmBoost id={b.id} seenHash={boostHash(b)} most={most} />}
      {b.status === "running" && <StopBoost id={b.id} />}
    </section>
  );
}
