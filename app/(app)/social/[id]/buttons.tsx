"use client";
import { SEND_ONLY, useCan } from "@/components/role";

import { useState } from "react";
import { Dialog, primary, quiet } from "../../forms/forms-client";
import { useRun } from "../run";
import { approvePostAction, declinePostAction, retryAction, unscheduleAction } from "../actions";

/** The owner's yes or no to a post an agent wrote. */
function DecisionInner({ id, seenHash, label, blocked }: { id: string; seenHash: string; label: string; blocked: boolean }) {
  const { run, pending, line } = useRun();
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");
  return (
    <div>
      <div className="flex flex-wrap gap-2">
        <button className={primary} disabled={pending || blocked} onClick={() => run(() => approvePostAction(id, seenHash))}>
          {pending ? "Working" : label}
        </button>
        <button className={quiet} disabled={pending} onClick={() => setDeclining(true)}>
          Decline
        </button>
      </div>
      {line}
      {declining && (
        <Dialog label="Decline this post" title="Decline this post" onClose={() => setDeclining(false)}>
          <label className="block text-[13px] font-medium">
            Reason
            <textarea rows={3} maxLength={500} className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px]" value={reason} onChange={(e) => setReason(e.target.value)} />
            <span className="mt-1 block text-xs font-normal text-muted">Optional. The agent can read it. The post becomes a draft again.</span>
          </label>
          <button className={primary} disabled={pending} onClick={() => run(() => declinePostAction(id, reason), () => setDeclining(false))}>
            Decline
          </button>
        </Dialog>
      )}
    </div>
  );
}

function RetryButtonInner({ id, unsure }: { id: string; unsure: boolean }) {
  const { run, pending, line } = useRun();
  return (
    <div>
      <button
        className={quiet}
        disabled={pending}
        onClick={() => {
          if (!unsure || confirm("This may already be on the channel. Trying again could post it twice. Go on?")) run(() => retryAction(id));
        }}
      >
        Try again
      </button>
      {line}
    </div>
  );
}

function UnscheduleInner({ id }: { id: string }) {
  const { run, pending, line } = useRun();
  return (
    <div>
      <button className={quiet} disabled={pending} onClick={() => run(() => unscheduleAction(id))}>
        Take back to change it
      </button>
      {line}
    </div>
  );
}

export function Decision(props: Parameters<typeof DecisionInner>[0]) {
  return useCan("send") ? <DecisionInner {...props} /> : <p className="text-[13px] text-muted">{SEND_ONLY}</p>;
}

export function RetryButton(props: Parameters<typeof RetryButtonInner>[0]) {
  return useCan("send") ? <RetryButtonInner {...props} /> : null;
}

export function Unschedule(props: Parameters<typeof UnscheduleInner>[0]) {
  return useCan("send") ? <UnscheduleInner {...props} /> : null;
}
