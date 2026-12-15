"use client";

import { useMemo } from "react";
import type { FormWho } from "@/db/schema";
import { Panel } from "@/components/ui";
import { useT } from "@/components/i18n";
import { countryName } from "@/lib/contacts/filter-types";
import { COUNTRIES } from "@/lib/site/countries";
import { field } from "../styles";

const label = "mb-1 block text-[13px] font-medium";
const hint = "mt-1 block text-xs text-muted";

/** Which visitors a form is for. Nothing chosen: everybody. */
export function WhoPanel({ value, onChange }: { value: FormWho; onChange: (w: FormWho) => void }) {
  const t = useT();
  const set = <K extends keyof FormWho>(k: K, v: FormWho[K] | undefined) => {
    const next = { ...value, [k]: v };
    if (v === undefined || v === "") delete next[k];
    onChange(next);
  };
  const names = useMemo(() => COUNTRIES.map((code) => ({ code, name: countryName(code, t.locale) })).sort((a, b) => a.name.localeCompare(b.name, t.locale)), [t.locale]);
  const chosen = value.countries ?? [];
  const money = (k: "cartMin" | "cartMax", l: string) => (
    <label className="block">
      <span className={label}>{l}</span>
      <input type="number" min={0} step="any" value={value[k] ?? ""} placeholder={t("Any")} onChange={(e) => set(k, e.target.value === "" ? undefined : Math.max(0, Number(e.target.value) || 0))} className={`${field} num`} />
    </label>
  );
  return (
    <Panel title={t("Who sees it")}>
      <div className="space-y-4">
        <p className="text-xs text-muted">{t("Leave everything open to show it to everybody. What you choose must all be true.")}</p>
        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className={label}>{t("Visitor")}</span>
            <select value={value.visitor ?? ""} onChange={(e) => set("visitor", (e.target.value || undefined) as FormWho["visitor"])} className={field}>
              <option value="">{t("Anyone")}</option>
              <option value="new">{t("Here for the first time")}</option>
              <option value="returning">{t("Was here on an earlier day")}</option>
            </select>
          </label>
          <label className="block">
            <span className={label}>{t("Device")}</span>
            <select value={value.device ?? ""} onChange={(e) => set("device", (e.target.value || undefined) as FormWho["device"])} className={field}>
              <option value="">{t("Any")}</option>
              <option value="phone">{t("Phone##device")}</option>
              <option value="computer">{t("Computer or tablet")}</option>
            </select>
          </label>
        </div>
        {value.visitor && <p className="text-xs text-muted">{t("Remembering a visitor needs their yes to cookies. Whoever did not give it counts as here for the first time.")}</p>}
        <div>
          <div className="grid grid-cols-2 gap-3">
            {money("cartMin", t("Cart worth at least"))}
            {money("cartMax", t("Cart worth at most"))}
          </div>
          {(value.cartMin !== undefined || value.cartMax !== undefined) && (
            <span className={hint}>{t.rich("Shopify and WooCommerce say what is in the cart by themselves. On another shop call <code>inboxmill.push([\"cart_total\", 45])</code>; until then the form stays hidden.", { code: (c) => <code>{c}</code> })}</span>
          )}
        </div>
        <label className="block">
          <span className={label}>{t("Came from")}</span>
          <input value={value.source ?? ""} maxLength={100} placeholder={t("Anywhere")} onChange={(e) => set("source", e.target.value)} className={field} />
          <span className={hint}>{t.rich("The <code>utm_source</code> of the link they followed, for example instagram.", { code: (c) => <code>{c}</code> })}</span>
        </label>
        <div>
          <label className="block">
            <span className={label}>{t("Countries")}</span>
            <select value="" onChange={(e) => e.target.value && set("countries", [...chosen, e.target.value])} className={field}>
              <option value="">{chosen.length ? t("Add another country") : t("Every country")}</option>
              {names.filter((c) => !chosen.includes(c.code)).map((c) => (
                <option key={c.code} value={c.code}>{c.name}</option>
              ))}
            </select>
          </label>
          {chosen.length > 0 && (
            <>
              <ul className="mt-2 flex flex-wrap gap-1.5">
                {chosen.map((code) => {
                  const name = countryName(code, t.locale);
                  return (
                    <li key={code}>
                      <button type="button" aria-label={t("Remove {name}", { name })} onClick={() => set("countries", chosen.length > 1 ? chosen.filter((x) => x !== code) : undefined)} className="inline-flex h-7 items-center gap-1.5 rounded-full bg-mist px-3 text-xs font-medium hover:bg-line">
                        {name} <span aria-hidden>×</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              <span className={hint}>{t("Told from the clock of the visitor's device, not from their address. Good enough for an offer, not for a legal rule.")}</span>
            </>
          )}
        </div>
      </div>
    </Panel>
  );
}
