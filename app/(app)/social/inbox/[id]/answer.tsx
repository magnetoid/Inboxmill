"use client";
import { SEND_ONLY, useCan } from "@/components/role";

import { useState } from "react";
import { useT } from "@/components/i18n";
import { primary, quiet } from "../../../forms/styles";
import { approveReplyAction, checkInboxAction, declineReplyAction, doneAction, replyAction } from "../../actions";
import { useRun } from "../../run";

function ReplyBoxInner({ id, note }: { id: string; note: string | null }) {
  const t = useT();
  const { run, pending, line } = useRun();
  const [text, setText] = useState("");
  return (
    <div>
      <label className="block text-[13px] font-medium">
        {t("Your answer")}
        <textarea rows={4} maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px]" />
        {note && <span className="block text-xs font-normal text-muted">{note}</span>}
      </label>
      <button className={`${primary} mt-2`} disabled={pending || !text.trim()} onClick={() => run(() => replyAction(id, text), () => setText(""))}>
        {pending ? t("Sending") : t("Send answer")}
      </button>
      {line}
    </div>
  );
}

function SuggestedReplyInner({ id, seenHash }: { id: string; seenHash: string }) {
  const t = useT();
  const { run, pending, line } = useRun();
  return (
    <div className="mt-3">
      <div className="flex gap-2">
        <button className={primary} disabled={pending} onClick={() => run(() => approveReplyAction(id, seenHash))}>
          {t("Approve and send")}
        </button>
        <button className={quiet} disabled={pending} onClick={() => run(() => declineReplyAction(id, ""))}>
          {t("Decline")}
        </button>
      </div>
      {line}
    </div>
  );
}

export function DoneButton({ id, done }: { id: string; done: boolean }) {
  const t = useT();
  const { run, pending } = useRun();
  return (
    <button className={quiet} disabled={pending} onClick={() => run(() => doneAction(id, !done))}>
      {done ? t("Open again") : t("Mark as done")}
    </button>
  );
}

export function CheckButton() {
  const t = useT();
  const { run, pending } = useRun();
  return (
    <button className={quiet} disabled={pending} onClick={() => run(checkInboxAction)}>
      {pending ? t("Checking") : t("Check now")}
    </button>
  );
}

export function ReplyBox(props: Parameters<typeof ReplyBoxInner>[0]) {
  const t = useT();
  return useCan("send") ? <ReplyBoxInner {...props} /> : <p className="text-[13px] text-muted">{t(SEND_ONLY)}</p>;
}

export function SuggestedReply(props: Parameters<typeof SuggestedReplyInner>[0]) {
  const t = useT();
  return useCan("send") ? <SuggestedReplyInner {...props} /> : <p className="text-[13px] text-muted">{t(SEND_ONLY)}</p>;
}
