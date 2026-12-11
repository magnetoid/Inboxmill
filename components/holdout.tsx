import { Panel } from "@/components/ui";
import { HOLDOUT_DAYS, type HoldoutResult } from "@/lib/campaigns/holdout";
import { money } from "@/lib/shop/stats";

const int = (n: number) => n.toLocaleString("en-IE");

/** Those who got it next to those held back. */
export function HoldoutPanel({ r, what, className }: { r: HoldoutResult; what: "campaign" | "flow"; className?: string }) {
  const each = (c: number) => money(Math.round(c), r.currency);
  const more = r.extraCents >= 0;
  return (
    <Panel title={`What this ${what} added`} className={className}>
      <dl className="grid gap-4 sm:grid-cols-2">
        {([[what === "campaign" ? "On the list" : "Went through the flow", r.got], ["Held back", r.held]] as const).map(([label, g]) => (
          <div key={label}>
            <dt className="text-xs text-muted">{label}</dt>
            <dd className="num font-display text-lg font-semibold">{each(g.perPersonCents)} a person</dd>
            <dd className="num text-xs text-muted">
              {int(g.buyers)} of {int(g.people)} ordered, {money(g.revenueCents, r.currency)} in all
            </dd>
          </div>
        ))}
      </dl>
      <p className="mt-4 text-[13.5px]" role="status">
        {r.verdict === "early"
          ? "Too early to say. It takes at least 100 people in each group and 20 who ordered."
          : r.verdict === "chance"
            ? "No proof of a difference: what there is could be luck."
            : more
              ? `People who got it spent more than luck explains: about ${money(r.extraCents, r.currency)} in extra sales.`
              : `People who got it spent less than those held back, more than luck explains: about ${money(-r.extraCents, r.currency)} less in all.`}
      </p>
      <p className="mt-2 text-xs text-muted">
        All paid orders within {HOLDOUT_DAYS} days after {what === "campaign" ? "the campaign started" : "someone first entered"}, whether or not they clicked. “{what === "campaign" ? "On the list" : "Went through the flow"}” is everyone who was not held back, also people an email did not reach, so both groups are alike.
        {r.openUntil ? ` Still counting until ${r.openUntil.toLocaleDateString("en-IE", { day: "numeric", month: "long" })}.` : ""}
      </p>
    </Panel>
  );
}
