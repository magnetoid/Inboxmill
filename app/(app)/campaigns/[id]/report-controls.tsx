"use client";
import { useCan } from "@/components/role";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Pause, Play, Square, Undo2 } from "lucide-react";
import { campaignControlAction, resendAction } from "../actions";

type ControlsProps = { id: string; status: string; flow: boolean; /** Some people got it and did not open it. */ again?: boolean };

/** Reloads the report every five seconds while the campaign is going out. */
export function AutoRefresh() {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => router.refresh(), 5000);
    return () => clearInterval(t);
  }, [router]);
  return null;
}

const quiet = "inline-flex h-9 items-center gap-1.5 rounded-lg border border-line bg-surface px-3.5 text-[13px] font-semibold hover:bg-mist disabled:opacity-50";

function useControl(id: string) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (what: Parameters<typeof campaignControlAction>[1], then?: () => void) =>
    start(async () => {
      const r = await campaignControlAction(id, what);
      if ("error" in r) setError(r.error);
      else {
        setError(null);
        then?.();
        router.refresh();
      }
    });
  return { pending, error, run };
}

function StatusControlsInner({ id, status, flow, again }: ControlsProps) {
  const canEdit = useCan("edit");
  const [resendError, setResendError] = useState<string | null>(null);
  const [copying, startCopy] = useTransition();
  const { pending, error, run } = useControl(id);
  const router = useRouter();
  return (
    <span className="flex items-center gap-2">
      {error && <span role="alert" className="text-[13px] text-stamp">{error}</span>}
      {status === "sending" && (
        <button disabled={pending} onClick={() => run("pause")} className={quiet}>
          <Pause size={14} /> Pause
        </button>
      )}
      {status === "paused" && !flow && (
        <button
          disabled={pending}
          onClick={() => {
            if (confirm("Stop this campaign for good? People who have not had it yet will not get it, and it cannot be resumed.")) run("stop");
          }}
          className={quiet}
        >
          <Square size={14} /> Stop for good
        </button>
      )}
      {status === "paused" && (
        <button disabled={pending} onClick={() => run("resume")} className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue px-3.5 text-[13px] font-semibold text-white hover:bg-[#1b39c4] disabled:opacity-50">
          <Play size={14} /> Resume
        </button>
      )}
      {resendError && <span role="alert" className="text-[13px] text-stamp">{resendError}</span>}
      {again && canEdit && (
        <button
          disabled={copying}
          onClick={() =>
            startCopy(async () => {
              const r = await resendAction(id);
              if ("error" in r) setResendError(r.error);
              else router.push(`/campaigns/${r.id}/edit`);
            })
          }
          className={quiet}
        >
          <Undo2 size={14} /> Send again to people who did not open
        </button>
      )}
      {status === "scheduled" && (
        <button disabled={pending} onClick={() => run("cancel", () => router.push(`/campaigns/${id}/edit`))} className={quiet}>
          <Undo2 size={14} /> Cancel schedule and edit
        </button>
      )}
    </span>
  );
}

function ResendUnconfirmedInner({ id, count }: { id: string; count: number }) {
  const { pending, error, run } = useControl(id);
  const people = `${count.toLocaleString("en-IE")} ${count === 1 ? "person" : "people"}`;
  return (
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-wheat/50 bg-wheat-soft px-5 py-4">
      <p className="max-w-[70ch] text-[13.5px]">
        <span className="font-semibold">
          {count.toLocaleString("en-IE")} {count === 1 ? "email" : "emails"} may or may not have gone out
        </span>{" "}
        because sending was interrupted. Sending again could give {count === 1 ? "this person" : "some of them"} the email twice.
        {error && <span role="alert" className="mt-1 block text-stamp">{error}</span>}
      </p>
      <button
        disabled={pending}
        onClick={() => {
          if (confirm(`Send this campaign again to ${people}? Some may already have it.`)) run("resend");
        }}
        className={quiet}
      >
        Re-send to {count === 1 ? "this" : "these"} {people}
      </button>
    </div>
  );
}

export function StatusControls(props: Parameters<typeof StatusControlsInner>[0]) {
  return useCan("send") ? <StatusControlsInner {...props} /> : null;
}

export function ResendUnconfirmed(props: Parameters<typeof ResendUnconfirmedInner>[0]) {
  return useCan("send") ? <ResendUnconfirmedInner {...props} /> : null;
}
