"use client";
import { SEND_ONLY, useCan } from "@/components/role";

import { useState } from "react";
import { useT } from "@/components/i18n";
import { Dialog } from "../../forms/forms-client";
import { field, primary, quiet } from "../../forms/styles";
import { confirmBoostAction, dropBoostAction, prepareBoostAction, stopBoostAction } from "../actions";
import { useRun } from "../run";

/** Examples in the boost form: codes and addresses, the same in every language. */
const WEB = "https://";
const CODES = "IE, DE";

function ConfirmBoostInner({ id, seenHash, most }: { id: string; seenHash: string; most: string }) {
  const t = useT();
  const { run, pending, line } = useRun();
  return (
    <div className="mt-4">
      <div className="flex flex-wrap gap-2">
        <button className={primary} disabled={pending} onClick={() => run(() => confirmBoostAction(id, seenHash))}>
          {pending ? t("Working") : t("Start and spend up to {most}", { most })}
        </button>
        <button className={quiet} disabled={pending} onClick={() => run(() => dropBoostAction(id, ""))}>
          {t("Do not start")}
        </button>
      </div>
      {line}
    </div>
  );
}

function StopBoostInner({ id }: { id: string }) {
  const t = useT();
  const { run, pending, line } = useRun();
  return (
    <div className="mt-4">
      <button className={quiet} disabled={pending} onClick={() => run(() => stopBoostAction(id))}>
        {t("Stop spending")}
      </button>
      {line}
    </div>
  );
}

/** Sets up a boost. Meta checks it; nothing is spent until it is started on the page. */
export function BoostButton({ targetId, accounts, goals, link }: { targetId: string; accounts: { id: string; name: string; currency: string }[]; goals: Record<string, string>; link: string }) {
  const t = useT();
  const { run, pending, line } = useRun();
  const [open, setOpen] = useState(false);
  const [v, setV] = useState({ adAccountId: accounts[0]?.id ?? "", budget: "20", days: "5", goal: "engagement", linkUrl: link, countries: "", ageMin: "18", ageMax: "65", payer: "" });
  const bind = (k: keyof typeof v) => ({ value: v[k], required: true, className: `${field} mt-1`, onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV({ ...v, [k]: e.target.value }) });
  const label = "block text-[13px] font-medium";
  const currency = accounts.find((a) => a.id === v.adAccountId)?.currency ?? "";
  const save = () =>
    run(
      () => prepareBoostAction({ targetId, adAccountId: v.adAccountId, budget: Number(v.budget), days: Number(v.days), goal: v.goal as "engagement", linkUrl: v.linkUrl, countries: v.countries.split(/[\s,]+/).filter(Boolean), ageMin: Number(v.ageMin), ageMax: Number(v.ageMax), payer: v.payer }),
      () => setOpen(false),
    );
  return (
    <>
      <button className={quiet} onClick={() => setOpen(true)}>
        {t("Boost")}
      </button>
      {open && (
        <Dialog label={t("Boost this post")} title={t("Boost this post")} onClose={() => setOpen(false)}>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            <label className={label}>
              {t("Pay from")}
              <select {...bind("adAccountId")}>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({a.currency})
                  </option>
                ))}
              </select>
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className={label}>
                {t("Most to spend in all, {currency}", { currency })}
                <input type="number" min={1} step="0.01" {...bind("budget")} />
              </label>
              <label className={label}>
                {t("Days")}
                <input type="number" min={1} max={60} {...bind("days")} />
              </label>
            </div>
            <label className={label}>
              {t("Goal")}
              <select {...bind("goal")}>
                {Object.entries(goals).map(([k, name]) => (
                  <option key={k} value={k}>
                    {t(name)}
                  </option>
                ))}
              </select>
            </label>
            <label className={label}>
              {t("Link")}
              <input type="url" placeholder={WEB} {...bind("linkUrl")} />
            </label>
            <label className={label}>
              {t("Countries")}
              <input placeholder={CODES} {...bind("countries")} />
              <span className="block text-xs font-normal text-muted">{t("Two-letter codes.")}</span>
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className={label}>
                {t("Youngest age")}
                <input type="number" min={18} max={65} {...bind("ageMin")} />
              </label>
              <label className={label}>
                {t("Oldest age")}
                <input type="number" min={18} max={65} {...bind("ageMax")} />
              </label>
            </div>
            <label className={label}>
              {t("Business that pays")}
              <input maxLength={100} {...bind("payer")} />
              <span className="block text-xs font-normal text-muted">{t("Shown with the ad in Europe.")}</span>
            </label>
            <button className={primary} disabled={pending}>
              {pending ? t("Checking") : t("Check with Meta")}
            </button>
            <p className="text-xs text-muted">{t("Nothing is spent yet. You see the figures once more before it starts.")}</p>
            {line}
          </form>
        </Dialog>
      )}
    </>
  );
}

export function ConfirmBoost(props: Parameters<typeof ConfirmBoostInner>[0]) {
  const t = useT();
  return useCan("send") ? <ConfirmBoostInner {...props} /> : <p className="text-[13px] text-muted">{t(SEND_ONLY)}</p>;
}

export function StopBoost(props: Parameters<typeof StopBoostInner>[0]) {
  return useCan("send") ? <StopBoostInner {...props} /> : null;
}
