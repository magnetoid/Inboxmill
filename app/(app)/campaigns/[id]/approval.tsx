"use client";
import { SEND_ONLY, useCan } from "@/components/role";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { X } from "lucide-react";
import { useT } from "@/components/i18n";
import { approveRequestAction, declineRequestAction } from "../actions";

const primary = "inline-flex h-9 items-center rounded-lg bg-blue px-3.5 text-[13px] font-semibold text-white hover:bg-[#1b39c4] disabled:opacity-50";
const quiet = "inline-flex h-9 items-center rounded-lg border border-line px-3.5 text-[13px] font-semibold hover:bg-mist disabled:opacity-50";

/** The owner's yes or no to a send an agent asked for. */
function ApprovalButtonsInner({ id, people, later, timePassed, seen }: { id: string; people: number; later: string | null; timePassed: boolean; seen: { requestedAt: string; recipients: number } }) {
  const t = useT();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [declining, setDeclining] = useState(false);

  useEffect(() => {
    if (!declining) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setDeclining(false);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [declining]);

  const approve = (sendNow: boolean) =>
    start(async () => {
      setError(null);
      const r = await approveRequestAction(id, sendNow, seen);
      if ("error" in r) {
        setError(r.error);
        // Show what is true now, so a second look is a look at the changed request.
        router.refresh();
        return;
      }
      router.push(r.scheduled ? "/campaigns?status=scheduled" : `/campaigns/${id}`);
      router.refresh();
    });

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        {later && !timePassed ? (
          <button disabled={pending} onClick={() => approve(false)} className={primary}>
            {pending ? t("Approving") : t("Approve and schedule for {when}", { when: later })}
          </button>
        ) : (
          <button disabled={pending} onClick={() => approve(true)} className={primary}>
            {pending ? t("Approving") : t("Approve and send to {n, plural, one {# person} other {# people}}", { n: people })}
          </button>
        )}
        <button disabled={pending} onClick={() => setDeclining(true)} className={quiet}>
          {t("Decline")}
        </button>
      </div>
      {timePassed && <p className="mt-2 text-[13px] text-muted">{t("The requested time has passed. Approving sends it now.")}</p>}
      {error && <p role="alert" className="mt-2 text-[13px] text-stamp">{error}</p>}

      {declining && (
        <div className="fixed inset-0 z-20 grid place-items-center bg-ink/40 p-4" onClick={() => setDeclining(false)}>
          <form
            role="dialog"
            aria-modal="true"
            aria-label={t("Decline send request")}
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              const reason = String(new FormData(e.currentTarget).get("reason") ?? "");
              start(async () => {
                const r = await declineRequestAction(id, reason);
                if ("error" in r) return setError(r.error);
                router.push(`/campaigns/${id}/edit`);
                router.refresh();
              });
            }}
            className="w-full max-w-lg space-y-4 rounded-2xl bg-surface p-6 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-xl font-semibold">{t("Decline this send")}</h2>
              <button type="button" aria-label={t("Close")} onClick={() => setDeclining(false)} className="grid h-8 w-8 place-items-center rounded-lg hover:bg-mist">
                <X size={16} />
              </button>
            </div>
            <label className="block">
              <span className="mb-1 block text-[13px] font-medium">{t("Reason")}</span>
              <textarea name="reason" rows={3} maxLength={500} autoFocus className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px]" />
              <span className="mt-1 block text-xs text-muted">{t("Optional. The agent can read it. The campaign becomes a draft again.")}</span>
            </label>
            <div className="flex gap-2">
              <button disabled={pending} className="inline-flex h-9 items-center rounded-lg bg-ink px-3.5 text-[13px] font-semibold text-white hover:bg-ink/90 disabled:opacity-50">
                {pending ? t("Declining") : t("Decline")}
              </button>
              <button type="button" onClick={() => setDeclining(false)} className={quiet}>
                {t("Keep waiting")}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

export function ApprovalButtons(props: Parameters<typeof ApprovalButtonsInner>[0]) {
  const t = useT();
  return useCan("send") ? <ApprovalButtonsInner {...props} /> : <p className="text-[13px] text-muted">{t(SEND_ONLY)}</p>;
}
