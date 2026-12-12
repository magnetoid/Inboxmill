"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Dialog, field, primary, quiet } from "../forms/forms-client";
import { MIN_EMAILS, SUNSET_MONTHS } from "@/lib/contacts/quiet-types";
import { countQuietAction, saveSunsetAction } from "./sending-actions";
import { useT } from "@/components/i18n";

/** Campaigns stop going to people who stopped reading. */
export function QuietPanel({ months, quietNow }: { months: number | null; quietNow: number }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 p-5">
      <p className="max-w-[60ch] text-[13.5px] text-muted">
        {months
          ? t("Campaigns leave out people who did nothing for {months} months: {n, plural, one {# person} other {# people}} right now. Flows still reach them, and any open, click, order or visit brings them back.", { months, n: quietNow })
          : t("Campaigns go to everyone subscribed, also to people who have not opened an email for a long time. Those make mail services trust your emails less.")}
      </p>
      <button type="button" className={quiet} onClick={() => setOpen(true)} aria-label={t("Change the rule for people who stopped reading")}>
        {months ? t("Change") : t("Leave them out")}
      </button>
      {open && <QuietDialog months={months} onClose={() => setOpen(false)} />}
    </div>
  );
}

function QuietDialog({ months, onClose }: { months: number | null; onClose: () => void }) {
  const t = useT();
  const router = useRouter();
  const [v, setV] = useState<number | null>(months ?? 6);
  const [n, setN] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  useEffect(() => {
    if (!v) return;
    let stale = false;
    setN(null);
    countQuietAction(v).then((x) => !stale && setN(x), () => {});
    return () => {
      stale = true;
    };
  }, [v]);
  return (
    <Dialog label={t("People who stopped reading")} title={t("People who stopped reading")} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          start(async () => {
            const r = await saveSunsetAction(v);
            if ("error" in r) return setError(t(r.error));
            router.refresh();
            onClose();
          });
        }}
      >
        <label className="block text-[13px] font-medium">
          {t("Leave people out of campaigns when they did nothing for")}
          <select className={`${field} mt-1`} value={v ?? ""} onChange={(e) => setV(e.target.value ? Number(e.target.value) : null)}>
            {SUNSET_MONTHS.map((k) => (
              <option key={k} value={k}>
                {t("{n} months", { n: k })}
              </option>
            ))}
            <option value="">{t("Never: campaigns go to everyone")}</option>
          </select>
          <span className="mt-1 block text-xs font-normal text-muted">{t("Nothing means no open, click, order or visit to your site, although they got at least {n} emails in that time.", { n: MIN_EMAILS })}</span>
        </label>
        <p role="status" className="rounded-xl bg-mist px-3 py-2.5 text-[13px]">
          {v ? (n === null ? t("Counting") : t("{n, plural, one {# person} other {# people}} would be left out today. It is looked at again every night.", { n })) : t("Everyone gets campaigns again.")}
        </p>
        <p className="text-xs text-muted">{t("They stay subscribed and can be written to on purpose: the filter “Stopped reading” finds them.")}</p>
        {error && <p role="alert" className="text-[13px] text-stamp">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className={quiet} onClick={onClose}>{t("Cancel")}</button>
          <button type="submit" className={primary} disabled={pending}>{pending ? t("Saving") : t("Save")}</button>
        </div>
      </form>
    </Dialog>
  );
}
