"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useOptimistic, useTransition } from "react";
import { useT } from "@/components/i18n";

/** The period the page is about. The mark slides to the choice at once, while its numbers are on their way. */
export function Period({ days, ranges }: { days: number; ranges: readonly number[] }) {
  const t = useT();
  const router = useRouter();
  const [shown, show] = useOptimistic(days);
  const [, start] = useTransition();
  const href = (d: number) => (d === 30 ? "/" : `/?days=${d}`);
  return (
    <nav className="relative grid h-9 rounded-lg bg-line/70 p-0.5" style={{ gridTemplateColumns: `repeat(${ranges.length}, minmax(0, 1fr))` }} aria-label={t("Period")}>
      <span aria-hidden="true" className="glide absolute inset-y-0.5 left-0.5 rounded-md bg-surface shadow-sm" style={{ width: `calc((100% - 4px) / ${ranges.length})`, transform: `translateX(${ranges.indexOf(shown) * 100}%)` }} />
      {ranges.map((d) => (
        <Link
          key={d}
          href={href(d)}
          scroll={false}
          aria-current={d === days ? "page" : undefined}
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
            e.preventDefault();
            start(() => {
              show(d);
              router.push(href(d), { scroll: false });
            });
          }}
          className={`relative grid place-items-center whitespace-nowrap rounded-md px-3 text-[13px] font-medium ${d === shown ? "text-ink" : "text-muted hover:text-ink"}`}
        >
          {t("{n} days", { n: d })}
        </Link>
      ))}
    </nav>
  );
}
