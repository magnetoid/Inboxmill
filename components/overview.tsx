"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Delta } from "@/components/ui";
import { useFormat, useT } from "@/components/i18n";
import { money, moneyShort } from "@/lib/money";

/** One figure of the period. `values` is the same figure per day, `whole` a paler line to compare it with. */
export type Metric = { key: string; label: string; value: number; kind: "count" | "money"; delta: number | null; note?: string; values: number[]; whole?: { label: string; values: number[] }; /** A level, not a sum: its scale need not start at zero. */ level?: boolean };

/** The top of the scale and its step, in round numbers. Whole steps only for things one counts. */
export function scaleOf(values: number[], level = false, whole = true): { min: number; max: number } {
  const high = Math.max(0, ...values);
  const low = level ? Math.min(...values) : 0;
  const span = (high - low) / 4;
  const pow = 10 ** Math.floor(Math.log10(span || 1));
  let step = [1, 2, 2.5, 5, 10].map((s) => s * pow).find((s) => s >= span && (!whole || Number.isInteger(s))) ?? 1;
  if (!span) step = 1;
  // A level that never moved runs through the middle, not along the floor like a zero.
  let min = level && !span ? Math.max(0, low - 2) : Math.floor(low / step) * step;
  while (min + step * 4 < high) {
    step = whole ? Math.ceil(step * 1.5) : step * 2;
    min = Math.floor(low / step) * step;
  }
  return { min, max: min + step * 4 };
}

/** A number that runs to its new value when it changes. The first one is simply there. */
function Rolling({ value, show }: { value: number; show: (n: number) => string }) {
  const [now, setNow] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const start = from.current;
    if (start === value) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      from.current = value;
      setNow(value);
      return;
    }
    let frame = 0;
    const began = performance.now();
    const tick = (at: number) => {
      const p = Math.min(1, (at - began) / 450);
      const n = p === 1 ? value : start + (value - start) * (1 - (1 - p) ** 3);
      from.current = n;
      setNow(n);
      if (p < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value]);
  return show(now);
}

const W = 1000;
const H = 260;
const STEPS = [4, 3, 2, 1, 0];

/** The figures of the period, and one chart that shows the figure one picks. */
export function Overview({ metrics, labels, currency }: { metrics: Metric[]; labels: string[]; currency: string }) {
  const t = useT();
  const f = useFormat();
  const id = useId();
  const [picked, setPicked] = useState(metrics[0].key);
  const [hover, setHover] = useState<number | null>(null);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const at = Math.max(0, metrics.findIndex((x) => x.key === picked));
  const metric = metrics[at];
  const isMoney = metric.kind === "money";
  const say = (kind: Metric["kind"]) => (n: number) => (kind === "money" ? money(Math.round(n), currency, f.locale) : f.number(Math.round(n)));
  const unit = isMoney ? 100 : 1;
  const all = [...metric.values, ...(metric.whole?.values ?? [])].map((v) => v / unit);
  const { min, max } = scaleOf(all, metric.level, !isMoney);
  const n = labels.length;
  const share = (v: number) => (v / unit - min) / (max - min);
  const x = (i: number) => (n > 1 ? (i / (n - 1)) * W : W / 2);
  const y = (v: number) => H - share(v) * H;
  const line = (vals: number[]) => vals.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const empty = !metric.level && all.every((v) => v === 0);
  const i = hover !== null && hover < n ? hover : null;
  const left = (k: number) => (n > 1 ? (k / (n - 1)) * 100 : 50);

  return (
    <section aria-label={t("The numbers of this period")} className="rounded-2xl bg-surface">
      <div
        role="tablist"
        aria-label={t("Choose what the chart shows")}
        className="grid grid-cols-2 gap-1 p-2 lg:grid-cols-4"
        onKeyDown={(e) => {
          const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: metrics.length - 1 }[e.key];
          if (to === undefined) return;
          e.preventDefault();
          const k = (to + metrics.length) % metrics.length;
          setPicked(metrics[k].key);
          tabs.current[k]?.focus();
        }}
      >
        {metrics.map((x, k) => (
          <button
            key={x.key}
            ref={(el) => {
              tabs.current[k] = el;
            }}
            type="button"
            role="tab"
            id={`${id}-${x.key}`}
            aria-selected={k === at}
            aria-controls={`${id}-chart`}
            tabIndex={k === at ? 0 : -1}
            onClick={() => setPicked(x.key)}
            className={`min-w-0 rounded-xl px-3 py-3 text-left sm:px-4 ${k === at ? "bg-mist" : "hover:bg-mist/50"}`}
          >
            <span className={`block truncate text-[13px] ${k === at ? "font-medium text-ink" : "text-muted"}`}>{x.label}</span>
            <span className="num mt-1 block font-display text-[26px] font-semibold leading-tight tracking-tight sm:text-[30px]">
              <Rolling value={x.value} show={say(x.kind)} />
            </span>
            <span className="num mt-1 flex min-h-5 flex-wrap items-center gap-x-1.5 text-xs text-muted">
              {x.delta !== null && <Delta value={x.delta} />}
              {x.note}
            </span>
          </button>
        ))}
      </div>

      <div id={`${id}-chart`} role="tabpanel" aria-labelledby={`${id}-${metric.key}`} className="px-4 pb-5 pt-4 sm:px-6">
        {metric.whole && !empty && (
          <p aria-hidden="true" className="fade-in mb-4 flex flex-wrap justify-end gap-x-4 text-xs text-muted">
            <span className="flex items-center gap-1.5"><span className="h-0.5 w-3.5 rounded-full bg-blue" /> {metric.label}</span>
            <span className="flex items-center gap-1.5"><span className="h-0.5 w-3.5 rounded-full bg-[#b4bfd0]" /> {metric.whole.label}</span>
          </p>
        )}
        {empty ? (
          <p className="grid h-[220px] place-items-center text-[13px] text-muted">{t("Nothing in this period yet.")}</p>
        ) : (
          <div className="flex gap-3">
            <div className="num flex h-[220px] shrink-0 flex-col justify-between text-right text-[11px] leading-none text-muted" aria-hidden="true">
              {STEPS.map((k) => {
                const v = min + ((max - min) / 4) * k;
                return <span key={k} className="flex h-0 items-center justify-end">{isMoney ? moneyShort(v * 100, currency, f.locale) : f.number(v)}</span>;
              })}
            </div>
            <div className="min-w-0 flex-1">
              <div
                className="relative h-[220px] touch-pan-y"
                onPointerMove={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setHover(Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left) / r.width) * (n - 1)))));
                }}
                onPointerLeave={() => setHover(null)}
              >
                {/* Drawn once from the left for each period. Between figures the line moves over to its new shape. */}
                <svg key={n} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible" role="img" aria-label={t("{label} per day", { label: metric.label })}>
                  <defs>
                    <linearGradient id={`${id}-fill`} x1="0" x2="0" y1="0" y2="1">
                      <stop offset="0" stopColor="#2347e6" stopOpacity="0.14" />
                      <stop offset="1" stopColor="#2347e6" stopOpacity="0" />
                    </linearGradient>
                  </defs>
                  {STEPS.map((k) => (
                    <line key={k} x1="0" x2={W} y1={H - (k / 4) * H} y2={H - (k / 4) * H} stroke="#edf0f4" vectorEffect="non-scaling-stroke" />
                  ))}
                  <g className="draw-in">
                    {metric.whole && <path d={line(metric.whole.values)} fill="none" stroke="#b4bfd0" strokeWidth="1.6" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />}
                    <path className="morph" d={`${line(metric.values)} L${W},${H} L0,${H} Z`} fill={`url(#${id}-fill)`} />
                    <path className="morph" d={line(metric.values)} fill="none" stroke="#2347e6" strokeWidth="2.2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
                  </g>
                </svg>
                {i !== null && (
                  <div aria-hidden="true" className="pointer-events-none">
                    <span className="absolute inset-y-0 w-px bg-ink/15" style={{ left: `${left(i)}%` }} />
                    <span className="absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-blue" style={{ left: `${left(i)}%`, top: `${(1 - share(metric.values[i])) * 100}%` }} />
                    <div className="num absolute top-1 z-10 whitespace-nowrap rounded-lg bg-ink px-3 py-2 text-xs text-white" style={left(i) > 60 ? { right: `${100 - left(i) + 1.5}%` } : { left: `${left(i) + 1.5}%` }}>
                      <p className="text-white/70">{labels[i]}</p>
                      <p className="text-[15px] font-semibold">{say(metric.kind)(metric.values[i])}</p>
                      {metric.whole && <p className="text-white/70">{metric.whole.label}: {say(metric.kind)(metric.whole.values[i])}</p>}
                    </div>
                  </div>
                )}
              </div>
              <div className="num mt-2.5 flex justify-between text-[11px] text-muted" aria-hidden="true">
                {[0, 0.5, 1].map((k) => (
                  <span key={k}>{labels[Math.round(k * (n - 1))]}</span>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
