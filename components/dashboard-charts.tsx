"use client";

import { useState } from "react";
import { money, moneyShort } from "@/lib/money";

const niceMax = (v: number) => {
  if (!(v > 0)) return 1;
  const pow = 10 ** Math.floor(Math.log10(v));
  const step = [1, 2, 2.5, 5, 10].find((s) => s * pow >= v / 4)! * pow;
  return step * 4;
};

/** Sales chart with a scale, and a readout that follows the pointer. Amounts are in cents. */
export function RevenueChart({ labels, store, mill, currency }: { labels: string[]; store: number[]; mill: number[]; currency: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const n = labels.length;
  const max = niceMax(Math.max(...store, ...mill) / 100) * 100;
  const W = 1000;
  const H = 260;
  const x = (i: number) => (n > 1 ? (i / (n - 1)) * W : W / 2);
  const y = (v: number) => H - (v / max) * H;
  const line = (vals: number[]) => vals.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const ticks = [1, 0.75, 0.5, 0.25, 0];
  const xTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(f * (n - 1)));
  const i = hover;

  return (
    <div className="flex gap-3">
      <div className="num flex h-[260px] flex-col justify-between py-0 text-right text-[11px] leading-none text-muted">
        {ticks.map((t) => (
          <span key={t} className="-translate-y-1/2 last:translate-y-0">
            {moneyShort(max * t, currency)}
          </span>
        ))}
      </div>
      <div className="min-w-0 flex-1">
        <div
          className="relative h-[260px] cursor-crosshair"
          onMouseMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setHover(Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left) / r.width) * (n - 1)))));
          }}
          onMouseLeave={() => setHover(null)}
        >
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full" role="img" aria-label="Sales per day: whole store and from Inboxmill">
            <defs>
              <linearGradient id="millFill" x1="0" x2="0" y1="0" y2="1">
                <stop offset="0" stopColor="#2347e6" stopOpacity="0.22" />
                <stop offset="1" stopColor="#2347e6" stopOpacity="0" />
              </linearGradient>
            </defs>
            {ticks.map((t) => (
              <line key={t} x1="0" x2={W} y1={H - t * H} y2={H - t * H} stroke="#e7ebf1" vectorEffect="non-scaling-stroke" />
            ))}
            <path d={line(store)} fill="none" stroke="#b4bfd0" strokeWidth="1.6" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
            <path d={`${line(mill)} L${W},${H} L0,${H} Z`} fill="url(#millFill)" />
            <path d={line(mill)} fill="none" stroke="#2347e6" strokeWidth="2.2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          </svg>

          {i !== null && (
            <>
              <div className="pointer-events-none absolute inset-y-0 w-px bg-ink/25" style={{ left: `${(i / (n - 1)) * 100}%` }} />
              {[
                { v: store[i], c: "#8d9ab0" },
                { v: mill[i], c: "#2347e6" },
              ].map((p) => (
                <span
                  key={p.c}
                  className="pointer-events-none absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white"
                  style={{ left: `${(i / (n - 1)) * 100}%`, top: `${(1 - p.v / max) * 100}%`, background: p.c }}
                />
              ))}
              <div
                className="pointer-events-none absolute top-2 z-10 w-44 rounded-lg border border-line bg-surface p-2.5 text-xs shadow-[0_6px_20px_rgba(20,33,61,0.12)]"
                style={i / (n - 1) > 0.6 ? { right: `${(1 - i / (n - 1)) * 100 + 1.5}%` } : { left: `${(i / (n - 1)) * 100 + 1.5}%` }}
              >
                <p className="mb-1.5 font-semibold">{labels[i]}</p>
                <p className="num flex justify-between">
                  <span className="flex items-center gap-1.5 text-muted">
                    <span className="h-2 w-2 rounded-full bg-[#b4bfd0]" /> Whole store
                  </span>
                  <span className="font-medium">{money(store[i], currency)}</span>
                </p>
                <p className="num mt-0.5 flex justify-between">
                  <span className="flex items-center gap-1.5 text-muted">
                    <span className="h-2 w-2 rounded-full bg-blue" /> From Inboxmill
                  </span>
                  <span className="font-medium">{money(mill[i], currency)}</span>
                </p>
                {store[i] > 0 && <p className="num mt-1.5 border-t border-line pt-1.5 text-muted">{((mill[i] / store[i]) * 100).toFixed(0)}% of the day&apos;s sales</p>}
              </div>
            </>
          )}
        </div>
        <div className="num relative mt-2 h-4 text-[11px] text-muted">
          {xTicks.map((t, k) => (
            <span
              key={t}
              className={`absolute whitespace-nowrap ${k === 0 ? "" : k === xTicks.length - 1 ? "-translate-x-full" : "-translate-x-1/2"}`}
              style={{ left: `${(t / (n - 1)) * 100}%` }}
            >
              {labels[t]}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Funnel drawn as one narrowing band, a lighter tint per step. */
export function Funnel({ steps }: { steps: { label: string; value: number; display: string; hint: string }[] }) {
  const W = 1000;
  const H = 84;
  const mid = H / 2;
  const max = steps[0].value;
  const half = (v: number) => Math.max(3, (Math.sqrt(max ? v / max : 0) * H) / 2);
  const seg = W / steps.length;
  const tints = ["#2347e6", "#4a67ec", "#7389f1", "#9dadf5", "#e9a93a"];
  const tint = (i: number) => (i === steps.length - 1 ? tints[4] : tints[i]);

  return (
    <div>
      <div className="grid" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}>
        {steps.map((s, i) => (
          <div key={s.label} className={`pb-3 pr-3 ${i ? "border-l border-line pl-4" : ""}`}>
            <p className="text-xs text-muted">{s.label}</p>
            <p className="num mt-0.5 font-display text-[22px] font-semibold leading-tight tracking-tight">{s.display}</p>
            <p className="num mt-0.5 text-xs text-muted">
              {i === 0 ? s.hint : <><span className="font-semibold text-ink">{steps[i - 1].value ? `${((s.value / steps[i - 1].value) * 100).toFixed(1)}%` : "–"}</span> {s.hint}</>}
            </p>
          </div>
        ))}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block h-[84px] w-full" aria-hidden="true">
        {steps.map((s, i) => {
          const a = half(s.value);
          const b = half(steps[i + 1]?.value ?? s.value);
          const x0 = i * seg;
          const x1 = x0 + seg - 3;
          const c = seg * 0.45;
          return (
            <path
              key={s.label}
              fill={tint(i)}
              d={`M${x0},${mid - a} C${x0 + c},${mid - a} ${x1 - c},${mid - b} ${x1},${mid - b} L${x1},${mid + b} C${x1 - c},${mid + b} ${x0 + c},${mid + a} ${x0},${mid + a} Z`}
            />
          );
        })}
      </svg>
    </div>
  );
}

export function GrowthBars({ weeks }: { weeks: { week: string; joined: number; left: number }[] }) {
  const max = Math.max(1, ...weeks.map((w) => Math.max(w.joined, w.left)));
  return (
    <div className="flex h-[170px] items-end gap-2" role="img" aria-label="People who joined and left, per week">
      {weeks.map((w) => (
        <div key={w.week} className="group flex h-full flex-1 flex-col justify-end" title={`Week of ${w.week}: ${w.joined} joined, ${w.left} left`}>
          <span className="num mb-1 text-center text-[11px] font-medium text-ink opacity-0 group-hover:opacity-100">{w.joined - w.left >= 0 ? "+" : ""}{w.joined - w.left}</span>
          <div className="shrink-0 rounded-t-[4px] bg-blue group-hover:bg-[#1b39c4]" style={{ height: `${(w.joined / max) * 62}%` }} />
          <div className="mt-px shrink-0 rounded-b-[4px] bg-stamp/55" style={{ height: `${(w.left / max) * 62}%` }} />
          <span className="num mt-1.5 whitespace-nowrap text-center text-[10.5px] text-muted">{w.week}</span>
        </div>
      ))}
    </div>
  );
}

export function Ring({ value, label }: { value: number; label: string }) {
  const r = 34;
  const c = 2 * Math.PI * r;
  return (
    <div className="relative h-[92px] w-[92px] shrink-0" role="img" aria-label={`${label}: ${value} out of 100`}>
      <svg viewBox="0 0 80 80" className="h-full w-full -rotate-90">
        <circle cx="40" cy="40" r={r} fill="none" stroke="#e7ebf1" strokeWidth="7" />
        <circle cx="40" cy="40" r={r} fill="none" stroke="#1f8a5b" strokeWidth="7" strokeLinecap="round" strokeDasharray={`${(value / 100) * c} ${c}`} />
      </svg>
      <div className="absolute inset-0 grid place-items-center">
        <span className="num font-display text-2xl font-semibold">{value}</span>
      </div>
    </div>
  );
}
