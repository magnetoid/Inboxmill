"use client";

import { useT } from "@/components/i18n";

export function GrowthBars({ weeks }: { weeks: { week: string; joined: number; left: number }[] }) {
  const t = useT();
  const max = Math.max(1, ...weeks.map((w) => Math.max(w.joined, w.left)));
  return (
    <div className="flex h-[170px] items-end gap-2" role="img" aria-label={t("People who joined and left, per week")}>
      {weeks.map((w) => (
        <div key={w.week} className="group flex h-full flex-1 flex-col justify-end" title={t("Week of {week}: {joined} joined, {left} left", { week: w.week, joined: String(w.joined), left: String(w.left) })}>
          <span className="num mb-1 text-center text-[11px] font-medium text-ink opacity-0 group-hover:opacity-100">{w.joined - w.left >= 0 ? "+" : ""}{w.joined - w.left}</span>
          <div className="shrink-0 rounded-t-[4px] bg-blue group-hover:bg-[#1b39c4]" style={{ height: `${(w.joined / max) * 62}%` }} />
          <div className="mt-px shrink-0 rounded-b-[4px] bg-stamp/55" style={{ height: `${(w.left / max) * 62}%` }} />
          <span className="num mt-1.5 whitespace-nowrap text-center text-[10.5px] text-muted">{w.week}</span>
        </div>
      ))}
    </div>
  );
}
