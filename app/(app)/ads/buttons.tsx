"use client";
import { useCan } from "@/components/role";

import { useState } from "react";
import { Dialog } from "../forms/forms-client";
import { field, primary, quiet } from "../forms/styles";
import { useRun } from "../social/run";
import { useFormat, useT } from "@/components/i18n";
import { m } from "@/lib/i18n/translate";
import { approveAudienceAction, createAudienceAction, declineAudienceAction, deleteAudienceAction, pauseAudienceAction, syncNowAction, takeFilterAction } from "./actions";

const CONFIRM = m("These people agreed to get ads from me, and I accept Google's Customer Match terms.");

function NewAudienceInner({ networks, filters }: { networks: { id: string; label: string; account: string }[]; filters: { id: string; name: string; people: number; words: string; hash: string }[] }) {
  const t = useT();
  const f = useFormat();
  const { run, pending, line } = useRun();
  const [open, setOpen] = useState(false);
  const [v, setV] = useState({ platform: networks[0]?.id ?? "", savedFilterId: filters[0]?.id ?? "", name: filters[0]?.name ?? "", confirmed: false });
  const label = "block text-[13px] font-medium";
  const chosen = filters.find((f) => f.id === v.savedFilterId);
  const network = networks.find((n) => n.id === v.platform);
  return (
    <>
      <button className={primary} onClick={() => setOpen(true)} disabled={!networks.length || !filters.length}>
        {t("New ad audience")}
      </button>
      {open && (
        <Dialog label={t("New ad audience")} title={t("New ad audience")} onClose={() => setOpen(false)}>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              run(() => createAudienceAction({ ...v, seenFilter: chosen?.hash ?? "" }), () => setOpen(false));
            }}
          >
            <label className={label}>
              {t("Send to")}
              <select className={`${field} mt-1`} value={v.platform} onChange={(e) => setV({ ...v, platform: e.target.value })}>
                {networks.map((n) => (
                  <option key={n.id} value={n.id}>
                    {t(n.label)}: {n.account}
                  </option>
                ))}
              </select>
            </label>
            <label className={label}>
              {t("Who")}
              <select className={`${field} mt-1`} value={v.savedFilterId} onChange={(e) => setV({ ...v, savedFilterId: e.target.value, name: v.name === chosen?.name ? (filters.find((f) => f.id === e.target.value)?.name ?? "") : v.name })}>
                {filters.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            </label>
            <label className={label}>
              {t("Name in the ad account")}
              <input className={`${field} mt-1`} required maxLength={100} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
            </label>
            {chosen && <p className="text-[13px]">{t("Subscribed people who match: {words}", { words: chosen.words })}</p>}
            {v.platform === "google" && (
              <label className="flex items-start gap-2 text-[13px]">
                <input type="checkbox" className="mt-0.5" required checked={v.confirmed} onChange={(e) => setV({ ...v, confirmed: e.target.checked })} />
                <span>{t(CONFIRM)}</span>
              </label>
            )}
            <p className="text-[13px] text-muted">
              {chosen ? t("{n, plural, one {{count} subscribed person} other {{count} subscribed people}} match now.", { n: chosen.people, count: f.number(chosen.people) }) : ""}{" "}
              {network
                ? t("Only their emails are sent, hashed, to {network}. It is kept in step every night: who unsubscribes is taken out.", { network: t(network.label) })
                : t("Only their emails are sent, hashed, to the ad account. It is kept in step every night: who unsubscribes is taken out.")}
            </p>
            {line}
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" className={quiet} onClick={() => setOpen(false)}>
                {t("Cancel")}
              </button>
              <button type="submit" className={primary} disabled={pending}>
                {pending ? t("Sending") : t("Make and send")}
              </button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  );
}

function AudienceButtonsInner({ id, status, seenHash, newFilter, canTake, google }: { id: string; status: string; seenHash: string; newFilter: string | null; canTake: boolean; google: boolean }) {
  const t = useT();
  const { run, pending, line } = useRun();
  const [sure, setSure] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  return (
    <div className="mt-4">
      {status === "awaiting_approval" && google && (
        <label className="mb-3 flex items-start gap-2 text-[13px]">
          <input type="checkbox" className="mt-0.5" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
          <span>{t(CONFIRM)}</span>
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        {status === "awaiting_approval" && (
          <>
            <button className={primary} disabled={pending || (google && !confirmed)} onClick={() => run(() => approveAudienceAction(id, seenHash, confirmed))}>
              {t("Approve and send")}
            </button>
            <button className={quiet} disabled={pending} onClick={() => run(() => declineAudienceAction(id))}>
              {t("Decline")}
            </button>
          </>
        )}
        {status === "active" && (
          <>
            <button className={quiet} disabled={pending} onClick={() => run(() => syncNowAction(id))}>
              {t("Sync now")}
            </button>
            <button className={quiet} disabled={pending} onClick={() => run(() => pauseAudienceAction(id, true))}>
              {t("Pause")}
            </button>
          </>
        )}
        {status === "paused" && (
          <button className={quiet} disabled={pending} onClick={() => run(() => pauseAudienceAction(id, false))}>
            {t("Resume")}
          </button>
        )}
        {newFilter && canTake && (
          <button className={quiet} disabled={pending} onClick={() => run(() => takeFilterAction(id, newFilter))}>
            {t("Use the new version")}
          </button>
        )}
        {status !== "awaiting_approval" &&
          (sure ? (
            <button className={quiet} disabled={pending} onClick={() => run(() => deleteAudienceAction(id))}>
              {t("Yes, stop and delete here")}
            </button>
          ) : (
            <button className={quiet} disabled={pending} onClick={() => setSure(true)}>
              {t("Delete")}
            </button>
          ))}
      </div>
      {sure && <p className="mt-2 text-[13px] text-muted">{t("Inboxmill stops keeping it in step. The audience stays in the ad account as it was last sent; delete it there if you want it gone.")}</p>}
      {line}
    </div>
  );
}

export function NewAudience(props: Parameters<typeof NewAudienceInner>[0]) {
  return useCan("send") ? <NewAudienceInner {...props} /> : null;
}

export function AudienceButtons(props: Parameters<typeof AudienceButtonsInner>[0]) {
  return useCan("send") ? <AudienceButtonsInner {...props} /> : null;
}
