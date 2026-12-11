"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Dialog } from "../forms/forms-client";
import { field, primary, quiet } from "../forms/styles";
import { useLocale, useT } from "@/components/i18n";
import { languageName, LOCALE_NAMES, LOCALES, type Locale } from "@/lib/i18n/locales";
import { saveLanguagesAction } from "./language-actions";

/** `mine` null: the browser's language. `customer` null: this person may not change it. */
export function LanguagePanel({ mine, customer }: { mine: Locale | null; customer: Locale | null }) {
  const t = useT();
  const reader = useLocale();
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 p-5">
      <div className="max-w-[60ch] space-y-1 text-[13.5px] text-muted">
        <p>{mine ? t("You read Inboxmill in {language}.", { language: languageName(mine, reader) }) : t("You read Inboxmill in your browser's language.")}</p>
        {customer && <p>{t("Your customers see pages, popups and email footers in {language}.", { language: languageName(customer, reader) })}</p>}
      </div>
      <button type="button" className={quiet} onClick={() => setOpen(true)}>
        {t("Change")}
      </button>
      {open && <LanguageDialog mine={mine} customer={customer} onClose={() => setOpen(false)} />}
    </div>
  );
}

function LanguageDialog({ mine, customer, onClose }: { mine: Locale | null; customer: Locale | null; onClose: () => void }) {
  const t = useT();
  const router = useRouter();
  const [me, setMe] = useState<string>(mine ?? "browser");
  const [them, setThem] = useState<string>(customer ?? "en");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <Dialog label={t("Language")} title={t("Language")} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const r = await saveLanguagesAction({ mine: me, ...(customer ? { customer: them } : {}) });
            if ("error" in r) return setError(r.error);
            onClose();
            router.refresh();
          });
        }}
      >
        <label className="block">
          <span className="mb-1 block text-[13px] font-medium">{t("Your language")}</span>
          <select value={me} onChange={(e) => setMe(e.target.value)} className={field}>
            <option value="browser">{t("The browser's language")}</option>
            {LOCALES.map((l) => (
              <option key={l} value={l}>
                {LOCALE_NAMES[l]}
              </option>
            ))}
          </select>
          <span className="mt-1 block text-xs text-muted">{t("Only for you. Everyone on the team chooses their own.")}</span>
        </label>
        {customer && (
          <label className="block">
            <span className="mb-1 block text-[13px] font-medium">{t("Your customers' language")}</span>
            <select value={them} onChange={(e) => setThem(e.target.value)} className={field}>
              {LOCALES.map((l) => (
                <option key={l} value={l}>
                  {LOCALE_NAMES[l]}
                </option>
              ))}
            </select>
            <span className="mt-1 block text-xs text-muted">
              {t("For the preference page, signup confirmations, the words built into popups, email footers, and prices and dates in emails. What you write yourself stays as you wrote it.")}
            </span>
          </label>
        )}
        {error && (
          <p role="alert" className="text-[13px] text-red-700">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className={quiet} onClick={onClose}>
            {t("Cancel")}
          </button>
          <button className={primary} disabled={pending}>
            {t("Save")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
