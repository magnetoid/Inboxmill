import type { ReactNode } from "react";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";

export function PageHeader({ title, lead, actions, preview = false }: { title: string; lead?: string; actions?: ReactNode; preview?: boolean }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="flex flex-wrap items-center gap-2.5 font-display text-[26px] font-semibold leading-tight tracking-tight">
          {title}
          {preview && <PreviewMark />}
        </h1>
        {lead && <p className="mt-1 max-w-[62ch] text-muted">{lead}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Panel({
  id,
  title,
  aside,
  children,
  className = "",
  flush = false,
  preview = false,
}: {
  id?: string;
  title?: string;
  preview?: boolean;
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
  flush?: boolean;
}) {
  return (
    <section id={id} className={`scroll-mt-20 rounded-xl border border-line bg-surface shadow-[0_1px_2px_rgba(20,33,61,0.04)] ${className}`}>
      {title && (
        <div className="flex items-center justify-between gap-3 px-5 pt-4">
          <h2 className="flex items-center gap-2 font-display text-base font-semibold">
            {title}
            {preview && <PreviewMark />}
          </h2>
          {aside}
        </div>
      )}
      <div className={flush ? "" : "p-5"}>{children}</div>
    </section>
  );
}

export function Button({
  children,
  kind = "primary",
  onClick,
}: {
  children: ReactNode;
  kind?: "primary" | "quiet";
  onClick?: () => void;
}) {
  const style =
    kind === "primary"
      ? "bg-blue text-white hover:bg-[#1b39c4]"
      : "border border-line bg-surface text-ink hover:bg-mist";
  return (
    <button onClick={onClick} className={`inline-flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-[13px] font-semibold ${style}`}>
      {children}
    </button>
  );
}

const tones = {
  blue: "bg-blue-soft text-blue",
  leaf: "bg-leaf-soft text-leaf",
  wheat: "bg-wheat-soft text-[#8a5d0c]",
  stamp: "bg-stamp-soft text-stamp",
  grey: "bg-mist text-muted",
} as const;

export type Tone = keyof typeof tones;

export function Badge({ children, tone = "grey" }: { children: ReactNode; tone?: Tone }) {
  return (
    <span className={`inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${tones[tone]}`}>
      {children}
    </span>
  );
}

export function Delta({ value }: { value: number }) {
  const up = value >= 0;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={`num inline-flex items-center text-xs font-semibold ${up ? "text-leaf" : "text-stamp"}`}>
      <Icon size={14} />
      {Math.abs(value)}%
    </span>
  );
}

export function Stat({ label, value, delta, note }: { label: string; value: string; delta?: number; note?: string }) {
  return (
    <div>
      <p className="text-[13px] text-muted">{label}</p>
      <p className="num mt-1 font-display text-2xl font-semibold tracking-tight">{value}</p>
      <p className="mt-0.5 flex items-center gap-1.5 text-xs text-muted">
        {delta !== undefined && <Delta value={delta} />}
        {note}
      </p>
    </div>
  );
}

export function Meter({ value, tone = "blue" }: { value: number; tone?: "blue" | "leaf" | "wheat" | "stamp" }) {
  const fill = { blue: "bg-blue", leaf: "bg-leaf", wheat: "bg-wheat", stamp: "bg-stamp" }[tone];
  return (
    <div className="h-1.5 w-full rounded-full bg-mist" role="img" aria-label={`${value}%`}>
      <div className={`h-full rounded-full ${fill}`} style={{ width: `${Math.min(100, value)}%` }} />
    </div>
  );
}

export const th = "px-5 py-2.5 text-left text-xs font-medium text-muted";
export const td = "px-5 py-3 align-middle";

/** Marks example numbers on parts of the app that are not built yet. */
export function PreviewMark() {
  return (
    <span title="Example numbers. This part is not built yet." className="cursor-help font-sans text-xs font-normal tracking-normal">
      <Badge tone="wheat">Preview</Badge>
    </span>
  );
}
