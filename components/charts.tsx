"use client";

import { useFormat, useT } from "@/components/i18n";

type Series = { name: string; color: string; values: number[]; fill?: boolean };

export function LineChart({ series, height = 220, labels }: { series: Series[]; height?: number; labels?: string[] }) {
  const f = useFormat();
  const w = 800;
  const h = height;
  const pad = 6;
  const max = Math.max(...series.flatMap((s) => s.values)) * 1.1;
  const n = series[0].values.length;
  const x = (i: number) => (i / (n - 1)) * w;
  const y = (v: number) => h - pad - (v / max) * (h - pad * 2);
  const path = (vals: number[]) => vals.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");

  return (
    <div>
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="block w-full" style={{ height }} role="img" aria-label={f.list(series.map((s) => s.name))}>
        {[0.25, 0.5, 0.75].map((g) => (
          <line key={g} x1="0" x2={w} y1={h * g} y2={h * g} stroke="#dce2ea" strokeDasharray="3 5" vectorEffect="non-scaling-stroke" />
        ))}
        {series.map((s) => (
          <g key={s.name}>
            {s.fill && <path d={`${path(s.values)} L${w},${h} L0,${h} Z`} fill={s.color} opacity="0.1" />}
            <path d={path(s.values)} fill="none" stroke={s.color} strokeWidth="2.2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          </g>
        ))}
      </svg>
      {labels && (
        <div className="num mt-2 flex justify-between text-xs text-muted">
          {labels.map((l) => (
            <span key={l}>{l}</span>
          ))}
        </div>
      )}
    </div>
  );
}

export function Legend({ items }: { items: { name: string; color: string }[] }) {
  return (
    <div className="flex flex-wrap gap-4 text-xs text-muted">
      {items.map((i) => (
        <span key={i.name} className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full" style={{ background: i.color }} />
          {i.name}
        </span>
      ))}
    </div>
  );
}

export function Spark({ values, color = "#2347e6" }: { values: number[]; color?: string }) {
  const max = Math.max(...values);
  const min = Math.min(...values);
  const pts = values
    .map((v, i) => `${(i / (values.length - 1)) * 80},${22 - ((v - min) / (max - min || 1)) * 20}`)
    .join(" ");
  return (
    <svg width="80" height="24" viewBox="0 0 80 24" aria-hidden="true">
      <polyline points={pts} fill="none" stroke={color} strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

/** The mill stream: messages go in on the left, orders come out on the right. */
export function MillStream({ steps }: { steps: { label: string; value: number; display: string }[] }) {
  const t = useT();
  const f = useFormat();
  const w = 1000;
  const h = 150;
  const mid = h / 2;
  const max = Math.max(1, steps[0].value);
  // square-root scale so the small end stays visible
  const half = (v: number) => Math.max(5, (Math.sqrt(v / max) * (h - 16)) / 2);
  const seg = w / steps.length;
  const xs = steps.map((_, i) => i * seg);
  const top: string[] = [];
  const bottom: string[] = [];
  steps.forEach((s, i) => {
    const a = half(s.value);
    const b = half(steps[i + 1]?.value ?? s.value * 0.9);
    const x0 = xs[i];
    const x1 = x0 + seg;
    const c = seg * 0.5;
    top.push(`${i ? "L" : "M"}${x0},${mid - a} C${x0 + c},${mid - a} ${x1 - c},${mid - b} ${x1},${mid - b}`);
    bottom.unshift(`L${x1},${mid + b} C${x1 - c},${mid + b} ${x0 + c},${mid + a} ${x0},${mid + a}`);
  });

  return (
    <div>
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="block h-[150px] w-full" role="img" aria-label={t("From messages sent to orders placed")}>
        <defs>
          <linearGradient id="stream" x1="0" x2="1">
            <stop offset="0" stopColor="#2347e6" />
            <stop offset="0.72" stopColor="#2347e6" />
            <stop offset="1" stopColor="#e9a93a" />
          </linearGradient>
        </defs>
        <path d={`${top.join(" ")} ${bottom.join(" ")} Z`} fill="url(#stream)" opacity="0.92" />
        {xs.slice(1).map((x) => (
          <line key={x} x1={x} x2={x} y1="0" y2={h} stroke="#fff" strokeWidth="2" vectorEffect="non-scaling-stroke" />
        ))}
      </svg>
      <div className="mt-3 grid" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}>
        {steps.map((s, i) => (
          <div key={s.label} className="pr-2">
            <p className="text-xs text-muted">{s.label}</p>
            <p className="num font-display text-lg font-semibold">{s.display}</p>
            {i > 0 && (
              <p className="num text-xs text-muted">{steps[i - 1].value ? t("{pct} of previous", { pct: f.percent(s.value / steps[i - 1].value) }) : "–"}</p>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
