import Link from "next/link";
import { Meter, Panel } from "@/components/ui";
import { getFormat, getT } from "@/lib/i18n/server";
import type { SurveyResult } from "@/lib/surveys/service";

/** What people answered to the questions in an email. */
export async function SurveyPanels({ results, className = "" }: { results: SurveyResult[]; className?: string }) {
  const t = await getT();
  const f = await getFormat();
  return results.map((r) => (
    <Panel key={`${r.block} ${r.question} ${r.kind}`} title={r.question} className={className}>
      <p className="text-[13.5px]">
        {r.score !== null && (
          <b className="num mr-2 font-display text-[26px] font-semibold">{r.kind === "nps" ? f.number(r.score, { signDisplay: "exceptZero" }) : f.number(r.score, { maximumFractionDigits: 1 })}</b>
        )}
        <span className="text-muted">
          {!r.answers ? t("Nobody has answered yet.") : r.kind === "stars" ? t("stars on average, from {n, plural, one {# answer} other {# answers}}", { n: r.answers }) : t("{n, plural, one {# answer} other {# answers}}", { n: r.answers })}
        </span>
      </p>
      {r.kind === "nps" && r.answers > 0 && <p className="mt-1 text-xs text-muted">{t("The share who chose 9 or 10, less the share who chose 6 or lower. It goes from −100 to 100; above 0 more people praise you than not.")}</p>}
      {r.answers > 0 && (
        <dl className="mt-4 grid grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-1.5 text-[13px]">
          {r.counts.map((c) => (
            <div key={c.label} className="contents">
              <dt className={r.kind === "choice" ? "max-w-56 break-words" : "num text-right"}>{c.label}</dt>
              <dd aria-hidden><Meter value={(c.n / r.answers) * 100} tone="blue" /></dd>
              <dd className="num text-right font-semibold">{f.number(c.n)}</dd>
            </div>
          ))}
        </dl>
      )}
      {r.words.length > 0 && (
        <ul className="mt-5 max-h-96 divide-y divide-line overflow-y-auto border-t border-line text-[13.5px]" aria-label={t("What they wrote")}>
          {r.words.map((w, i) => (
            <li key={i} className="py-3">
              <p className="whitespace-pre-wrap break-words">{w.words}</p>
              <p className="mt-1 text-xs text-muted">
                {w.label}, {w.contactId && w.email ? <Link href={`/audience/${w.contactId}`} className="font-medium hover:text-blue">{w.email}</Link> : t("a deleted contact")}, {f.dateTime(w.at)}
              </p>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  ));
}
