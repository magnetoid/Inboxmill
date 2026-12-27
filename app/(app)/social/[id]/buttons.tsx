"use client";
import { useConfirm } from "@/components/confirm";
import { SEND_ONLY, useCan } from "@/components/role";

import { useState } from "react";
import { useT } from "@/components/i18n";
import { Dialog, primary, quiet } from "../../forms/forms-client";
import { useRun } from "../run";
import { approvePostAction, declinePostAction, retryAction, unscheduleAction } from "../actions";

/** The owner's yes or no to a post an agent wrote. */
function DecisionInner({ id, seenHash, label, blocked }: { id: string; seenHash: string; label: string; blocked: boolean }) {
  const t = useT();
  const { run, pending, line } = useRun();
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");
  return (
    <div>
      <div className="flex flex-wrap gap-2">
        <button className={primary} disabled={pending || blocked} onClick={() => run(() => approvePostAction(id, seenHash))}>
          {pending ? t("Working") : label}
        </button>
        <button className={quiet} disabled={pending} onClick={() => setDeclining(true)}>
          {t("Decline")}
        </button>
      </div>
      {line}
      {declining && (
        <Dialog label={t("Decline this post")} title={t("Decline this post")} onClose={() => setDeclining(false)} unsaved={!!reason.trim()}>
          <label className="block text-[13px] font-medium">
            {t("Reason")}
            <textarea rows={3} maxLength={500} className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px]" value={reason} onChange={(e) => setReason(e.target.value)} />
            <span className="mt-1 block text-xs font-normal text-muted">{t("Optional. The agent can read it. The post becomes a draft again.")}</span>
          </label>
          <button className={primary} disabled={pending} onClick={() => run(() => declinePostAction(id, reason), () => setDeclining(false))}>
            {t("Decline")}
          </button>
        </Dialog>
      )}
    </div>
  );
}

function RetryButtonInner({ id, unsure }: { id: string; unsure: boolean }) {
  const t = useT();
  const ask = useConfirm();
  const { run, pending, line } = useRun();
  return (
    <div>
      <button
        className={quiet}
        disabled={pending}
        onClick={async () => {
          if (!unsure || (await ask(t("Post it again? It may already be on the channel, and would then be there twice."), t("Try again")))) run(() => retryAction(id));
        }}
      >
        {t("Try again")}
      </button>
      {line}
    </div>
  );
}

function UnscheduleInner({ id }: { id: string }) {
  const t = useT();
  const { run, pending, line } = useRun();
  return (
    <div>
      <button className={quiet} disabled={pending} onClick={() => run(() => unscheduleAction(id))}>
        {t("Take back to change it")}
      </button>
      {line}
    </div>
  );
}

export function Decision(props: Parameters<typeof DecisionInner>[0]) {
  const t = useT();
  return useCan("send") ? <DecisionInner {...props} /> : <p className="text-[13px] text-muted">{t(SEND_ONLY)}</p>;
}

export function RetryButton(props: Parameters<typeof RetryButtonInner>[0]) {
  return useCan("send") ? <RetryButtonInner {...props} /> : null;
}

export function Unschedule(props: Parameters<typeof UnscheduleInner>[0]) {
  return useCan("send") ? <UnscheduleInner {...props} /> : null;
}
