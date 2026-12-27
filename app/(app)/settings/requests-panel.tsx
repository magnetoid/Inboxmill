"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Dialog, field, primary, quiet } from "../forms/forms-client";
import { approveRequestAction, declineRequestAction } from "./request-actions";
import { useFormat, useT } from "@/components/i18n";

/** toLocaleString() with no options: the date and the time with seconds. */
const LONG: Intl.DateTimeFormatOptions = { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" };

export type RequestView = { id: string; kind: string; summary: string; keyName: string; warning: string | null; error: string | null; at: string };

/** Connection changes an agent asked for. Nothing here has changed anything yet. */
export function RequestsPanel({ requests }: { requests: RequestView[] }) {
  const t = useT();
  const f = useFormat();
  const router = useRouter();
  const [open, setOpen] = useState<RequestView | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  /** Approved and saved, but the mail provider did not accept the details. */
  const [warning, setWarning] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const close = () => {
    // The answer may be a warning the owner has to read. (The buttons below hold the close() from before they were pressed.)
    if (pending) return;
    // The page still shows the request until now, so that this dialog stays on it.
    if (warning) router.refresh();
    setWarning(null);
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
                {t.rich("{kind} <muted>asked by {key}</muted>", { kind: t(r.kind), key: r.keyName, muted: (c) => <span className="font-normal text-muted">{c}</span> })}
              </p>
              <p className="text-[13px] text-muted">{r.summary}</p>
            </div>
            <button type="button" className={primary} onClick={() => (setOpen(r), setError(r.error))}>
              {t("Review")}
            </button>
          </li>
        ))}
      </ul>
      {open && (
        // A new answer opens the dialog afresh: a second Escape closes it in the browser, whatever onClose says.
        <Dialog key={warning ?? error ?? ""} label={t("Connection request")} title={t("{kind}: change asked by {key}", { kind: t(open.kind), key: open.keyName })} onClose={close} unsaved={!warning && !!reason.trim()} wide>
          {warning ? (
          <div className="space-y-3">
            <p className="text-[13.5px]">{open.summary}</p>
            <p role="alert" className="break-words text-[13px] text-stamp">{t("Saved, but the check of these details failed: {error}", { error: t(warning) })}</p>
            <div className="flex justify-end">
              <button type="button" className={primary} onClick={close}>
                {t("Close")}
              </button>
            </div>
          </div>
          ) : (
          <div className="space-y-3">
            <p className="text-[13.5px]">{open.summary}</p>
            <p className="text-xs text-muted">{t("Asked {when}. The password or secret that came with it is stored encrypted and is not shown. Nothing has changed yet.", { when: f.dateWith(open.at, LONG) })}</p>
            {open.warning && <p className="rounded-xl border border-wheat bg-wheat-soft px-3 py-2 text-[13px]">{open.warning}</p>}
            <label className="block text-[13px] font-medium">
              {t("Reason, if you decline (the agent can read it)")}
              <input className={`${field} mt-1`} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
            </label>
            {error && (
              <p role="alert" className="text-[13px] text-stamp">
                {error}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className={quiet} disabled={pending} onClick={close}>
                {t("Not now")}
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
                {t("Decline")}
              </button>
              <button
                type="button"
                className={primary}
                disabled={pending}
                onClick={() =>
                  start(async () => {
                    const r = await approveRequestAction(open.id);
                    if ("ok" in r && r.warning) return setWarning(r.warning);
                    router.refresh();
                    if ("error" in r) return setError(t(r.error));
                    close();
                  })
                }
              >
                {pending ? t("Working") : t("Approve and save")}
              </button>
            </div>
          </div>
          )}
        </Dialog>
      )}
    </>
  );
}
