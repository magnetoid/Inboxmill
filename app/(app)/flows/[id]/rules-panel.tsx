"use client";

import { useState } from "react";
import { DoorOpen } from "lucide-react";
import { FilterBuilder } from "@/components/filter-builder";
import { useT } from "@/components/i18n";
import { describeFilter, emptyFilter, type Filter } from "@/lib/contacts/filter-types";
import { aboutOf, describeAbout, type Again, type Rules, type Trigger } from "@/lib/flows/types";
import { Dialog, field, primary, quiet } from "../../forms/forms-client";
import { onceOrAgain } from "../flows-client";
import { AboutFields, blankAbout } from "./step-fields";

/** Who gets in, who leaves early and how often a person may come: in a few lines, with a dialog to change them. */
export function RulesPanel({ rules, trigger, fields, locked, pending, error, onSave, onClose }: { rules: Rules; trigger: Trigger; fields: string[]; locked: boolean; pending: boolean; error: string | null; onSave: (r: Rules, done: () => void) => void; onClose: () => void }) {
  const t = useT();
  const [draft, setDraft] = useState<Rules | null>(null);
  const can = aboutOf(trigger.type);
  const close = () => (setDraft(null), onClose());
  const again = rules.again;
  const lines = [
    rules.only && t("Only people who match: {filter}.", { filter: describeFilter(rules.only, t) }),
    rules.about && t("Only when {what}.", { what: describeAbout(rules.about, t) }),
    rules.exit?.ordered && t("People leave as soon as they order."),
    rules.exit?.filter && t("People leave once they match: {filter}.", { filter: describeFilter(rules.exit.filter, t) }),
    again?.mode === "once" && t("A person goes through this flow once."),
    again?.mode === "always" && t("A person can come again every time it starts, but is never in the flow twice at once."),
    again?.mode === "days" && t("A person comes in at most once in {n, plural, one {# day} other {# days}}.", { n: again.days }),
  ].filter((x): x is string => !!x);
  const set = (patch: Partial<Rules>) => setDraft((d) => ({ ...d, ...patch }));
  const exit = (patch: NonNullable<Rules["exit"]>) => setDraft((d) => ({ ...d, exit: { ...d?.exit, ...patch } }));
  const section = "rounded-xl border border-line p-3.5";
  const tick = "flex items-center gap-2 text-[13px] font-medium";
  return (
    <section aria-label={t("Who gets in, and who leaves")} className="mb-5 flex items-start gap-3 rounded-xl border border-line bg-surface px-4 py-3 text-[13px]">
      <DoorOpen size={16} className="mt-0.5 shrink-0 text-muted" />
      <div className="min-w-0 flex-1">
        <p className="font-medium">{t("Who gets in, and who leaves")}</p>
        {lines.length ? (
          <ul className="text-muted">
            {lines.map((l) => (
              <li key={l} className="break-words">
                {l}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted">{t("Everyone the start brings in, and they stay until the end.")}</p>
        )}
      </div>
      {!locked && (
        <button type="button" className="shrink-0 font-semibold text-blue hover:underline" aria-label={t("Change who gets in and who leaves")} onClick={() => setDraft(rules)}>
          {t("Change")}
        </button>
      )}
      {draft && (
        <Dialog label={t("Who gets in, and who leaves")} title={t("Who gets in, and who leaves")} onClose={close} wide>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              onSave(draft, () => setDraft(null));
            }}
          >
            <div className={section}>
              <label className={tick}>
                <input type="checkbox" className="h-4 w-4 accent-blue" checked={!!draft.only} onChange={(e) => set({ only: e.target.checked ? emptyFilter() : undefined })} />
                {t("Only let some people in")}
              </label>
              {draft.only && (
                <div className="mt-3">
                  <FilterBuilder value={draft.only} onChange={(only: Filter) => set({ only })} fields={fields} />
                </div>
              )}
            </div>
            {(can.length > 0 || draft.about) && (
              <div className={section}>
                <label className={tick}>
                  <input type="checkbox" className="h-4 w-4 accent-blue" checked={!!draft.about} onChange={(e) => set({ about: e.target.checked ? blankAbout(can[0]) : undefined })} />
                  {t("Only for some orders, carts, products or events")}
                </label>
                {draft.about && (
                  <div className="mt-3">
                    <AboutFields value={draft.about} can={can.length ? can : [draft.about.what]} onChange={(about) => set({ about })} />
                  </div>
                )}
              </div>
            )}
            <div className={section}>
              <label className={tick}>
                <input type="checkbox" className="h-4 w-4 accent-blue" checked={!!draft.exit?.ordered} onChange={(e) => exit({ ordered: e.target.checked })} />
                {t("Leave as soon as they order")}
              </label>
            </div>
            <div className={section}>
              <label className={tick}>
                <input type="checkbox" className="h-4 w-4 accent-blue" checked={!!draft.exit?.filter} onChange={(e) => exit({ filter: e.target.checked ? emptyFilter() : undefined })} />
                {t("Leave once they match a condition")}
              </label>
              {draft.exit?.filter && (
                <div className="mt-3 space-y-2">
                  <FilterBuilder value={draft.exit.filter} onChange={(filter: Filter) => exit({ filter })} fields={fields} />
                  <p className="text-xs text-muted">{t("Looked at before every step.")}</p>
                </div>
              )}
            </div>
            <div className={`${section} grid gap-3 sm:grid-cols-2`}>
              <label className="block text-[13px] font-medium">
                {t("How often a person may come in")}
                <select
                  className={`${field} mt-1`}
                  value={draft.again?.mode ?? ""}
                  onChange={(e) => set({ again: e.target.value === "days" ? { mode: "days", days: 30 } : e.target.value ? ({ mode: e.target.value } as Again) : undefined })}
                >
                  <option value="">{t("As usual for this start")}</option>
                  <option value="once">{t("Once")}</option>
                  <option value="always">{t("Every time")}</option>
                  <option value="days">{t("At most once in some days")}</option>
                </select>
              </label>
              {draft.again?.mode === "days" && (
                <label className="block text-[13px] font-medium">
                  {t("Days")}
                  <input type="number" min={1} max={3650} className={`${field} num mt-1`} value={draft.again.days} onChange={(e) => set({ again: { mode: "days", days: Math.round(Number(e.target.value)) } })} required />
                </label>
              )}
              {!draft.again && <p className="self-end text-xs text-muted sm:pb-2">{onceOrAgain(t, trigger)}</p>}
            </div>
            {error && (
              <p role="alert" className="text-[13px] text-stamp">
                {error}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" className={quiet} onClick={close}>
                {t("Cancel")}
              </button>
              <button type="submit" className={primary} disabled={pending}>
                {pending ? t("Saving") : t("Save")}
              </button>
            </div>
          </form>
        </Dialog>
      )}
    </section>
  );
}
