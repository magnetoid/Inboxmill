"use client";

import { useState } from "react";
import { primary, quiet } from "../../../forms/styles";
import { approveReplyAction, checkInboxAction, declineReplyAction, doneAction, replyAction } from "../../actions";
import { useRun } from "../../run";

export function ReplyBox({ id, note }: { id: string; note: string | null }) {
  const { run, pending, line } = useRun();
  const [text, setText] = useState("");
  return (
    <div>
      <label className="block text-[13px] font-medium">
        Your answer
        <textarea rows={4} maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px]" />
        {note && <span className="block text-xs font-normal text-muted">{note}</span>}
      </label>
      <button className={`${primary} mt-2`} disabled={pending || !text.trim()} onClick={() => run(() => replyAction(id, text), () => setText(""))}>
        {pending ? "Sending" : "Send answer"}
      </button>
      {line}
    </div>
  );
}

export function SuggestedReply({ id, seenHash }: { id: string; seenHash: string }) {
  const { run, pending, line } = useRun();
  return (
    <div className="mt-3">
      <div className="flex gap-2">
        <button className={primary} disabled={pending} onClick={() => run(() => approveReplyAction(id, seenHash))}>
          Approve and send
        </button>
        <button className={quiet} disabled={pending} onClick={() => run(() => declineReplyAction(id, ""))}>
          Decline
        </button>
      </div>
      {line}
    </div>
  );
}

export function DoneButton({ id, done }: { id: string; done: boolean }) {
  const { run, pending } = useRun();
  return (
    <button className={quiet} disabled={pending} onClick={() => run(() => doneAction(id, !done))}>
      {done ? "Open again" : "Mark as done"}
    </button>
  );
}

export function CheckButton() {
  const { run, pending } = useRun();
  return (
    <button className={quiet} disabled={pending} onClick={() => run(checkInboxAction)}>
      {pending ? "Checking" : "Check now"}
    </button>
  );
}
