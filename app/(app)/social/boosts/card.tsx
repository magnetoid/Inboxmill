import type { ReactNode } from "react";
import { Badge, type Tone } from "@/components/ui";
import { getFormat, getT } from "@/lib/i18n/server";
import { m } from "@/lib/i18n/translate";
import { boostHash, GOALS, type Boost } from "@/lib/social/boosts";
import { ConfirmBoost, StopBoost } from "./boost-buttons";

const STATUS: Record<string, [string, Tone]> = { checked: [m("Not started"), "grey"], awaiting_approval: [m("Waits for your approval"), "wheat"], starting: [m("Starting"), "blue"], running: [m("Running"), "leaf"], stopped: [m("Stopped"), "grey"], ended: [m("Ended"), "grey"], failed: [m("Failed"), "stamp"], unconfirmed: [m("Not confirmed"), "stamp"], declined: [m("Not used##declined"), "grey"] };
/** What Meta counts. */
const RESULT: Record<string, string> = { impressions: m("Impressions"), reach: m("Reach"), clicks: m("Clicks"), engagement: m("Engagement") };

/** One boost, with every figure the owner agrees to. */
export async function BoostCard({ boost: b, title }: { boost: Boost; title?: ReactNode }) {
  const [t, f] = await Promise.all([getT(), getFormat()]);
  const most = f.money(b.budgetCents, b.currency);
  const shownTo = { min: b.ageMin, max: b.ageMax, countries: b.countries.join(", ") };
  const rows: [string, string][] = [
    [t("The most it can cost"), t("{most} in all, over {days, plural, one {# day} other {# days}}", { most, days: b.days })],
    [t("Paid from"), `${b.adAccountName} (${b.adAccountId})`],
    [t("Goal"), t(GOALS[b.goal] ?? b.goal)],
    [t("Link"), b.linkUrl],
    [t("Shown to"), b.ageMax === 65 ? t("People aged {min, number} to 65 and over in {countries}", shownTo) : t("People aged {min, number} to {max, number} in {countries}", shownTo)],
    [t("Named as payer"), b.payer],
    ...(b.spentCents !== null ? ([[t("Spent so far"), f.money(b.spentCents, b.currency)]] as [string, string][]) : []),
    ...Object.entries(b.results ?? {}).map(([k, v]): [string, string] => [k in RESULT ? t(RESULT[k]) : k[0].toUpperCase() + k.slice(1), f.number(v)]),
  ];
  const [label, tone] = STATUS[b.status] ?? [b.status, "grey" as Tone];
  const waits = b.status === "checked" || b.status === "awaiting_approval";
  return (
    <section aria-label={t("Boost")} className="rounded-xl border border-line bg-surface p-5">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="min-w-0 truncate font-display text-base font-semibold">{title ?? t("Boost")}</h2>
        <Badge tone={tone}>{t(label)}</Badge>
      </div>
      {b.status === "awaiting_approval" && <p className="mb-3 text-[13.5px]">{t("An agent suggests this boost. No money is spent until you start it.")}</p>}
      <dl className="grid gap-x-4 gap-y-1.5 text-[13.5px] sm:grid-cols-[170px_1fr]">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted">{k}</dt>
            <dd className="break-words">{v}</dd>
          </div>
        ))}
      </dl>
      {b.error && <p className="mt-3 text-[13px] text-stamp">{t(b.error)}</p>}
      {waits && <ConfirmBoost id={b.id} seenHash={boostHash(b)} most={most} />}
      {b.status === "running" && <StopBoost id={b.id} />}
    </section>
  );
}
