import { Panel } from "@/components/ui";
import { HOLDOUT_DAYS, type HoldoutResult } from "@/lib/campaigns/holdout";
import { getFormat, getT } from "@/lib/i18n/server";

/** Those who got it next to those held back. */
export async function HoldoutPanel({ r, what, className }: { r: HoldoutResult; what: "campaign" | "flow"; className?: string }) {
  const t = await getT();
  const f = await getFormat();
  const each = (c: number) => f.money(Math.round(c), r.currency);
  const more = r.extraCents >= 0;
  const got = what === "campaign" ? t("On the list") : t("Went through the flow");
  return (
    <Panel title={what === "campaign" ? t("What this campaign added") : t("What this flow added")} className={className}>
      <dl className="grid gap-4 sm:grid-cols-2">
        {([[got, r.got], [t("Held back"), r.held]] as const).map(([label, g]) => (
          <div key={label}>
            <dt className="text-xs text-muted">{label}</dt>
            <dd className="num font-display text-lg font-semibold">{t("{amount} a person", { amount: each(g.perPersonCents) })}</dd>
            <dd className="num text-xs text-muted">
              {t("{buyers, number} of {people, number} ordered, {amount} in all", { buyers: g.buyers, people: g.people, amount: f.money(g.revenueCents, r.currency) })}
            </dd>
          </div>
        ))}
      </dl>
      <p className="mt-4 text-[13.5px]" role="status">
        {r.verdict === "early"
          ? t("Too early to say. It takes at least 100 people in each group and 20 who ordered.")
          : r.verdict === "chance"
            ? t("No proof of a difference: what there is could be luck.")
            : more
              ? t("People who got it spent more than luck explains: about {amount} in extra sales.", { amount: f.money(r.extraCents, r.currency) })
              : t("People who got it spent less than those held back, more than luck explains: about {amount} less in all.", { amount: f.money(-r.extraCents, r.currency) })}
      </p>
      <p className="mt-2 text-xs text-muted">
        {what === "campaign"
          ? t("All paid orders within {days, number} days after the campaign started, whether or not they clicked. “On the list” is everyone who was not held back, also people an email did not reach, so both groups are alike.", { days: HOLDOUT_DAYS })
          : t("All paid orders within {days, number} days after someone first entered, whether or not they clicked. “Went through the flow” is everyone who was not held back, also people an email did not reach, so both groups are alike.", { days: HOLDOUT_DAYS })}
        {r.openUntil && <> {t("Still counting until {date}.", { date: f.dateWith(r.openUntil, { day: "numeric", month: "long" }) })}</>}
      </p>
    </Panel>
  );
}
