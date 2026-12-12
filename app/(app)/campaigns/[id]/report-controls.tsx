"use client";
import { useConfirm } from "@/components/confirm";
import { useCan } from "@/components/role";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Pause, Play, Square, Undo2 } from "lucide-react";
import { useT } from "@/components/i18n";
import { campaignControlAction, resendAction } from "../actions";

type ControlsProps = { id: string; status: string; flow: boolean; /** Some people got it and did not open it. */ again?: boolean };

/** Reloads the report every five seconds while the campaign is going out. */
export function AutoRefresh() {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => router.refresh(), 5000);
    return () => clearInterval(timer);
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
  const t = useT();
  const ask = useConfirm();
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
          <Pause size={14} /> {t("Pause")}
        </button>
      )}
      {status === "paused" && !flow && (
        <button
          disabled={pending}
          onClick={async () => {
            if (await ask(t("Stop this campaign for good? People who have not had it yet will not get it, and it cannot be resumed."), t("Stop for good"))) run("stop");
          }}
          className={quiet}
        >
          <Square size={14} /> {t("Stop for good")}
        </button>
      )}
      {status === "paused" && (
        <button disabled={pending} onClick={() => run("resume")} className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue px-3.5 text-[13px] font-semibold text-white hover:bg-[#1b39c4] disabled:opacity-50">
          <Play size={14} /> {t("Resume")}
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
          <Undo2 size={14} /> {t("Send again to people who did not open")}
        </button>
      )}
      {status === "scheduled" && (
        <button disabled={pending} onClick={() => run("cancel", () => router.push(`/campaigns/${id}/edit`))} className={quiet}>
          <Undo2 size={14} /> {t("Cancel schedule and edit")}
        </button>
      )}
    </span>
  );
}

function ResendUnconfirmedInner({ id, count }: { id: string; count: number }) {
  const t = useT();
  const ask = useConfirm();
  const { pending, error, run } = useControl(id);
  return (
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-wheat/50 bg-wheat-soft px-5 py-4">
      <p className="max-w-[70ch] text-[13.5px]">
        {t.rich("<b>{n, plural, one {# email} other {# emails}} may or may not have gone out</b> because sending was interrupted. Sending again could give {n, plural, one {this person} other {some of them}} the email twice.", {
          n: count,
          b: (c) => <span className="font-semibold">{c}</span>,
        })}
        {error && <span role="alert" className="mt-1 block text-stamp">{error}</span>}
      </p>
      <button
        disabled={pending}
        onClick={async () => {
          if (await ask(t("Send this campaign again to {n, plural, one {# person} other {# people}}? Some may already have it.", { n: count }), t("Send again"))) run("resend");
        }}
        className={quiet}
      >
        {t("Re-send to {n, plural, one {this # person} other {these # people}}", { n: count })}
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
