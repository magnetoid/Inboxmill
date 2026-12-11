"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Dialog, field, primary, quiet } from "../forms/forms-client";
import { warmupCap, WARMUP_DAYS } from "@/lib/campaigns/timing-types";
import { saveSendingAction } from "./sending-actions";
import { useFormat, useT } from "@/components/i18n";

export type SendingView = { limitHours: number | null; warmup: { day: number; cap: number; left: number } | null };
const CHOICES = [12, 24, 48, 72, 168];
/** A limit in whole days when it is more than one day of them, else in hours. */
const span = (h: number) => (h % 24 === 0 && h > 24 ? { unit: "days", n: h / 24 } : { unit: "hours", n: h });
const START = "2026-01-01";
const example = (day: number) => warmupCap(START, new Date(Date.parse(START) + (day - 1) * 86_400_000).toISOString().slice(0, 10)) ?? 0;

/** How often one person may be written to, and the slow start of a new sending address. */
export function SendingPanel({ view }: { view: SendingView }) {
  const t = useT();
  const f = useFormat();
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 p-5">
      <div className="max-w-[60ch] space-y-1 text-[13.5px] text-muted">
        <p>
          {view.limitHours
            ? t("A campaign skips people who had another email within {unit, select, days {{n, plural, one {# day} other {# days}}} other {{n, plural, one {# hour} other {# hours}}}}.", span(view.limitHours))
            : t("No message limit: people get every campaign they match.")}
        </p>
        <p>
          {view.warmup
            ? t("Warming up, day {day} of {days}: up to {cap, plural, one {# email} other {# emails}} today, {left} left.", { day: view.warmup.day, days: WARMUP_DAYS, cap: view.warmup.cap, left: f.number(view.warmup.left) })
            : t("No warm-up is running.")}
        </p>
      </div>
      <button type="button" className={quiet} onClick={() => setOpen(true)}>
        {t("Change")}
      </button>
      {open && <SendingDialog view={view} onClose={() => setOpen(false)} />}
    </div>
  );
}

function SendingDialog({ view, onClose }: { view: SendingView; onClose: () => void }) {
  const t = useT();
  const f = useFormat();
  const router = useRouter();
  const [limit, setLimit] = useState(view.limitHours);
  const [warmup, setWarmup] = useState(!!view.warmup);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const choices = [...new Set([...CHOICES, ...(view.limitHours ? [view.limitHours] : [])])].sort((a, b) => a - b);
  return (
    <Dialog label={t("Sending rules")} title={t("Sending rules")} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const r = await saveSendingAction({ limitHours: limit, warmup });
            if ("error" in r) return setError(t(r.error));
            router.refresh();
            onClose();
          });
        }}
      >
        <label className="block text-[13px] font-medium">
          {t("Message limit")}
          <select className={`${field} mt-1`} value={limit ?? ""} onChange={(e) => setLimit(e.target.value ? Number(e.target.value) : null)}>
            <option value="">{t("No limit")}</option>
            {choices.map((h) => (
              <option key={h} value={h}>
                {t("At most one email in {unit, select, days {{n, plural, one {# day} other {# days}}} other {{n, plural, one {# hour} other {# hours}}}}", span(h))}
              </option>
            ))}
          </select>
          <span className="mt-1 block text-xs font-normal text-muted">{t("Campaigns skip people who had any email within that time. Flow emails always go out, and count. A campaign can be set to go to everyone anyway.")}</span>
        </label>
        <label className="flex items-start gap-2 text-[13px] font-medium">
          <input type="checkbox" checked={warmup} onChange={(e) => setWarmup(e.target.checked)} className="mt-0.5 accent-blue" />
          <span>
            {t("Warm up a new sending address")}
            <span className="mt-1 block text-xs font-normal text-muted">
              {t("Mail services distrust an address that sends thousands of emails on its first day. For {days} days, campaigns send a little more each day: {a} on day 1, {b} on day 8, {c} on day 15, {d} on day 22. The rest of a campaign waits for the next day. Flow emails are not held back.", {
                days: WARMUP_DAYS,
                a: f.number(example(1)),
                b: f.number(example(8)),
                c: f.number(example(15)),
                d: f.number(example(22)),
              })}
            </span>
          </span>
        </label>
        {error && <p role="alert" className="text-[13px] text-stamp">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className={quiet} onClick={onClose}>
            {t("Cancel")}
          </button>
          <button type="submit" className={primary} disabled={pending}>
            {pending ? t("Saving") : t("Save")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
