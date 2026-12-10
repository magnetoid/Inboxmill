"use client";
import { useCan } from "@/components/role";

import { useState } from "react";
import { Dialog } from "../forms/forms-client";
import { field, primary, quiet } from "../forms/styles";
import { useRun } from "../social/run";
import { approveAudienceAction, createAudienceAction, declineAudienceAction, deleteAudienceAction, pauseAudienceAction, syncNowAction, takeFilterAction } from "./actions";

const CONFIRM = "These people agreed to get ads from me, and I accept Google's Customer Match terms.";

function NewAudienceInner({ networks, filters }: { networks: { id: string; label: string; account: string }[]; filters: { id: string; name: string; people: number; words: string; hash: string }[] }) {
  const { run, pending, line } = useRun();
  const [open, setOpen] = useState(false);
  const [v, setV] = useState({ platform: networks[0]?.id ?? "", savedFilterId: filters[0]?.id ?? "", name: filters[0]?.name ?? "", confirmed: false });
  const label = "block text-[13px] font-medium";
  const chosen = filters.find((f) => f.id === v.savedFilterId);
  const network = networks.find((n) => n.id === v.platform);
  return (
    <>
      <button className={primary} onClick={() => setOpen(true)} disabled={!networks.length || !filters.length}>
        New ad audience
      </button>
      {open && (
        <Dialog label="New ad audience" title="New ad audience" onClose={() => setOpen(false)}>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              run(() => createAudienceAction({ ...v, seenFilter: chosen?.hash ?? "" }), () => setOpen(false));
            }}
          >
            <label className={label}>
              Send to
              <select className={`${field} mt-1`} value={v.platform} onChange={(e) => setV({ ...v, platform: e.target.value })}>
                {networks.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.label}: {n.account}
                  </option>
                ))}
              </select>
            </label>
            <label className={label}>
              Who
              <select className={`${field} mt-1`} value={v.savedFilterId} onChange={(e) => setV({ ...v, savedFilterId: e.target.value, name: v.name === chosen?.name ? (filters.find((f) => f.id === e.target.value)?.name ?? "") : v.name })}>
                {filters.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            </label>
            <label className={label}>
              Name in the ad account
              <input className={`${field} mt-1`} required maxLength={100} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
            </label>
            {chosen && <p className="text-[13px]">Subscribed people who match: {chosen.words}</p>}
            {v.platform === "google" && (
              <label className="flex items-start gap-2 text-[13px]">
                <input type="checkbox" className="mt-0.5" required checked={v.confirmed} onChange={(e) => setV({ ...v, confirmed: e.target.checked })} />
                <span>{CONFIRM}</span>
              </label>
            )}
            <p className="text-[13px] text-muted">
              {chosen ? `${chosen.people.toLocaleString("en-IE")} subscribed ${chosen.people === 1 ? "person" : "people"} match now.` : ""} Only their emails are sent, hashed, to {network?.label ?? "the ad account"}. It is kept in step every night: who unsubscribes is taken out.
            </p>
            {line}
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" className={quiet} onClick={() => setOpen(false)}>
                Cancel
              </button>
              <button type="submit" className={primary} disabled={pending}>
                {pending ? "Sending" : "Make and send"}
              </button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  );
}

function AudienceButtonsInner({ id, status, seenHash, newFilter, canTake, google }: { id: string; status: string; seenHash: string; newFilter: string | null; canTake: boolean; google: boolean }) {
  const { run, pending, line } = useRun();
  const [sure, setSure] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  return (
    <div className="mt-4">
      {status === "awaiting_approval" && google && (
        <label className="mb-3 flex items-start gap-2 text-[13px]">
          <input type="checkbox" className="mt-0.5" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
          <span>{CONFIRM}</span>
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        {status === "awaiting_approval" && (
          <>
            <button className={primary} disabled={pending || (google && !confirmed)} onClick={() => run(() => approveAudienceAction(id, seenHash, confirmed))}>
              Approve and send
            </button>
            <button className={quiet} disabled={pending} onClick={() => run(() => declineAudienceAction(id))}>
              Decline
            </button>
          </>
        )}
        {status === "active" && (
          <>
            <button className={quiet} disabled={pending} onClick={() => run(() => syncNowAction(id))}>
              Sync now
            </button>
            <button className={quiet} disabled={pending} onClick={() => run(() => pauseAudienceAction(id, true))}>
              Pause
            </button>
          </>
        )}
        {status === "paused" && (
          <button className={quiet} disabled={pending} onClick={() => run(() => pauseAudienceAction(id, false))}>
            Resume
          </button>
        )}
        {newFilter && canTake && (
          <button className={quiet} disabled={pending} onClick={() => run(() => takeFilterAction(id, newFilter))}>
            Use the new version
          </button>
        )}
        {status !== "awaiting_approval" &&
          (sure ? (
            <button className={quiet} disabled={pending} onClick={() => run(() => deleteAudienceAction(id))}>
              Yes, stop and delete here
            </button>
          ) : (
            <button className={quiet} disabled={pending} onClick={() => setSure(true)}>
              Delete
            </button>
          ))}
      </div>
      {sure && <p className="mt-2 text-[13px] text-muted">Inboxmill stops keeping it in step. The audience stays in the ad account as it was last sent; delete it there if you want it gone.</p>}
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
