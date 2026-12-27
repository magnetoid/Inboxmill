"use client";

import { useFormat, useT } from "@/components/i18n";

export function GrowthBars({ weeks }: { weeks: { week: string; joined: number; left: number }[] }) {
  const t = useT();
  const f = useFormat();
  const max = Math.max(1, ...weeks.map((w) => Math.max(w.joined, w.left)));
  return (
    <>
    {/* A picture for the eye; the numbers are in the table under it, for a finger, the keyboard and a screen reader. */}
    <div className="flex h-[170px] items-end gap-2" aria-hidden="true">
      {weeks.map((w) => (
        <div key={w.week} className="group flex h-full flex-1 flex-col justify-end" title={t("Week of {week}: {joined} joined, {left} left", { week: w.week, joined: String(w.joined), left: String(w.left) })}>
          <span className="num mb-1 text-center text-[11px] font-medium text-ink opacity-0 group-hover:opacity-100">{w.joined - w.left >= 0 ? "+" : ""}{w.joined - w.left}</span>
          <div className="shrink-0 rounded-t-[4px] bg-blue group-hover:bg-[#1b39c4]" style={{ height: `${(w.joined / max) * 62}%` }} />
          <div className="mt-px shrink-0 rounded-b-[4px] bg-stamp/55" style={{ height: `${(w.left / max) * 62}%` }} />
          <span className="num mt-1.5 whitespace-nowrap text-center text-[10.5px] text-muted">{w.week}</span>
        </div>
      ))}
    </div>
    <details className="mt-3 text-[13px]">
      <summary className="w-fit cursor-pointer py-1 font-medium text-muted hover:text-ink">{t("Show the numbers")}</summary>
      <table className="mt-1 w-full">
        <caption className="sr-only">{t("People who joined and left, per week")}</caption>
        <thead>
          <tr className="border-b border-line text-xs text-muted">
            <th scope="col" className="py-1.5 text-left font-medium">{t("Week of")}</th>
            <th scope="col" className="py-1.5 text-right font-medium">{t("Joined")}</th>
            <th scope="col" className="py-1.5 text-right font-medium">{t("Left the list")}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {weeks.map((w) => (
            <tr key={w.week}>
              <th scope="row" className="num py-1.5 text-left font-normal">{w.week}</th>
              <td className="num py-1.5 text-right">{f.number(w.joined)}</td>
              <td className="num py-1.5 text-right">{f.number(w.left)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
    </>
  );
}
