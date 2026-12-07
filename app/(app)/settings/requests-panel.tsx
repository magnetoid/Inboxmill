"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Dialog, field, primary, quiet } from "../forms/forms-client";
import { approveRequestAction, declineRequestAction } from "./request-actions";

export type RequestView = { id: string; kind: string; summary: string; keyName: string; warning: string | null; error: string | null; at: string };

/** Connection changes an agent asked for. Nothing here has changed anything yet. */
export function RequestsPanel({ requests }: { requests: RequestView[] }) {
  const router = useRouter();
  const [open, setOpen] = useState<RequestView | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const close = () => {
    setOpen(null);
    setReason("");
    setError(null);
  };
  return (
    <>
      <ul className="mt-2 divide-y divide-line">
        {requests.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
            <div className="max-w-[70ch]">
              <p className="font-medium">
                {r.kind} <span className="font-normal text-muted">asked by {r.keyName}</span>
              </p>
              <p className="text-[13px] text-muted">{r.summary}</p>
            </div>
            <button type="button" className={primary} onClick={() => (setOpen(r), setError(r.error))}>
              Review
            </button>
          </li>
        ))}
      </ul>
      {open && (
        <Dialog label="Connection request" title={`${open.kind}: change asked by ${open.keyName}`} onClose={close} wide>
          <div className="space-y-3">
            <p className="text-[13.5px]">{open.summary}</p>
            <p className="text-xs text-muted">Asked {new Date(open.at).toLocaleString()}. The password or secret that came with it is stored encrypted and is not shown. Nothing has changed yet.</p>
            {open.warning && <p className="rounded-xl border border-wheat bg-wheat-soft px-3 py-2 text-[13px]">{open.warning}</p>}
            <label className="block text-[13px] font-medium">
              Reason, if you decline (the agent can read it)
              <input className={`${field} mt-1`} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
            </label>
            {error && (
              <p role="alert" className="text-[13px] text-stamp">
                {error}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className={quiet} onClick={close}>
                Not now
              </button>
              <button
                type="button"
                className={quiet}
                disabled={pending}
                onClick={() =>
                  start(async () => {
                    await declineRequestAction(open.id, reason);
                    router.refresh();
                    close();
                  })
                }
              >
                Decline
              </button>
              <button
                type="button"
                className={primary}
                disabled={pending}
                onClick={() =>
                  start(async () => {
                    const r = await approveRequestAction(open.id);
                    router.refresh();
                    if ("error" in r) return setError(r.error);
                    close();
                  })
                }
              >
                {pending ? "Working" : "Approve and save"}
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  );
}
