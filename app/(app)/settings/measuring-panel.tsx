"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Dialog, field, primary, quiet } from "../forms/forms-client";
import type { Tracking } from "@/lib/tracking";
import { saveTrackingAction } from "./sending-actions";
import { useT } from "@/components/i18n";

/** UTM tags on links, and how long after a click an order still counts for an email. */
export function MeasuringPanel({ view }: { view: Tracking }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 p-5">
      <div className="max-w-[60ch] space-y-1 text-[13.5px] text-muted">
        <p>{view.utm ? t("Links in your emails tell Google Analytics where a visit came from: {tags}", { tags: `utm_source=${view.source}, utm_medium=${view.medium}` }) : t("Links in your emails carry no UTM tags.")}</p>
        <p>
          {view.openDays
            ? t("An order counts for an email clicked up to {clicks, plural, one {# day} other {# days}} before, or else opened up to {opens, plural, one {# day} other {# days}} before.", { clicks: view.clickDays, opens: view.openDays })
            : t("An order counts for an email clicked up to {clicks, plural, one {# day} other {# days}} before.", { clicks: view.clickDays })}
        </p>
      </div>
      <button type="button" className={quiet} onClick={() => setOpen(true)} aria-label={t("Change links and sales")}>
        {t("Change")}
      </button>
      {open && <MeasuringDialog view={view} onClose={() => setOpen(false)} />}
    </div>
  );
}

function MeasuringDialog({ view, onClose }: { view: Tracking; onClose: () => void }) {
  const t = useT();
  const router = useRouter();
  const [v, setV] = useState(view);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const days = (list: number[], now: number) => [...new Set([...list, now])].sort((a, b) => a - b);
  return (
    <Dialog label={t("Links and sales")} title={t("Links and sales")} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          start(async () => {
            const r = await saveTrackingAction(v);
            if ("error" in r) return setError(t(r.error));
            router.refresh();
            onClose();
          });
        }}
      >
        <label className="flex items-start gap-2 text-[13px] font-medium">
          <input type="checkbox" checked={v.utm} onChange={(e) => setV({ ...v, utm: e.target.checked })} className="mt-0.5 accent-blue" />
          <span>
            {t("Add UTM tags to links")}
            <span className="mt-1 block text-xs font-normal text-muted">{t("Added when someone clicks, so it also works for emails already sent. The campaign's name is the third tag. A link with UTM tags of its own keeps them.")}</span>
          </span>
        </label>
        {v.utm && (
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-[13px] font-medium">
              {t("Source")}
              <input className={`${field} mt-1`} value={v.source} maxLength={50} required onChange={(e) => setV({ ...v, source: e.target.value })} />
            </label>
            <label className="block text-[13px] font-medium">
              {t("Medium")}
              <input className={`${field} mt-1`} value={v.medium} maxLength={50} required onChange={(e) => setV({ ...v, medium: e.target.value })} />
            </label>
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-[13px] font-medium">
            {t("Count an order after a click for")}
            <select className={`${field} mt-1`} value={v.clickDays} onChange={(e) => setV({ ...v, clickDays: Number(e.target.value) })}>
              {days([1, 3, 5, 7, 14, 30], v.clickDays).map((n) => (
                <option key={n} value={n}>
                  {t("{n, plural, one {# day} other {# days}}", { n })}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-[13px] font-medium">
            {t("And after an open for")}
            <select className={`${field} mt-1`} value={v.openDays} onChange={(e) => setV({ ...v, openDays: Number(e.target.value) })}>
              <option value={0}>{t("Opens do not count")}</option>
              {days([1, 2, 3, 5], v.openDays).filter(Boolean).map((n) => (
                <option key={n} value={n}>
                  {t("{n, plural, one {# day} other {# days}}", { n })}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="text-xs text-muted">{t("The last click wins over any open. A change counts for orders from now on; sales already counted stay as they are.")}</p>
        {error && <p role="alert" className="text-[13px] text-stamp">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className={quiet} onClick={onClose}>{t("Cancel")}</button>
          <button type="submit" className={primary} disabled={pending}>{pending ? t("Saving") : t("Save")}</button>
        </div>
      </form>
    </Dialog>
  );
}
