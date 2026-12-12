"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useConfirm } from "@/components/confirm";
import { useFormat, useT } from "@/components/i18n";
import { SEND_ONLY, useCan } from "@/components/role";
import type { Waiting } from "@/lib/flows/service";
import { Dialog } from "../../forms/forms-client";
import { flowPeopleAction, takeOutAction } from "../actions";

/** The people waiting at one step, with a way to take one out. */
export function PeopleDialog({ flowId, stepId, where, total, onClose }: { flowId: string; stepId: string; where: string; total: number; onClose: () => void }) {
  const t = useT();
  const f = useFormat();
  const ask = useConfirm();
  const canSend = useCan("send");
  const [people, setPeople] = useState<Waiting[] | null>(null);
  const [pending, start] = useTransition();
  useEffect(() => {
    let here = true;
    flowPeopleAction(flowId, stepId).then((p) => here && setPeople(p), () => here && setPeople([]));
    return () => {
      here = false;
    };
  }, [flowId, stepId]);
  const title = t("{where}: waiting now", { where });
  return (
    <Dialog label={title} title={title} onClose={onClose} wide>
      {!people ? (
        <p className="text-[13px] text-muted">{t("Loading")}</p>
      ) : !people.length ? (
        <p className="text-[13px] text-muted">{t("Nobody waits here now.")}</p>
      ) : (
        <>
          <ul className="max-h-[60vh] divide-y divide-line overflow-y-auto">
            {people.map((p) => (
              <li key={p.runId} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5 text-[13px]">
                <div className="min-w-0">
                  <Link href={`/audience/${p.contactId}`} className="break-all font-semibold text-blue hover:underline">
                    {p.name || p.email}
                  </Link>
                  {p.name && <span className="ml-2 break-all text-muted">{p.email}</span>}
                  <p className="text-xs text-muted">{t("Came in {entered}. Goes on {next} at the latest.", { entered: f.dateTime(p.enteredAt), next: f.dateTime(p.nextAt) })}</p>
                </div>
                <button
                  type="button"
                  className="font-semibold text-stamp hover:underline disabled:opacity-50"
                  disabled={pending || !canSend}
                  title={canSend ? undefined : t(SEND_ONLY)}
                  aria-label={t("Take {who} out of the flow", { who: p.email })}
                  onClick={async () => {
                    if (!(await ask(t("Take {who} out of the flow? They get nothing more from it this time.", { who: p.email }), t("Take out")))) return;
                    start(async () => {
                      await takeOutAction(flowId, p.runId);
                      setPeople(await flowPeopleAction(flowId, stepId));
                    });
                  }}
                >
                  {t("Take out")}
                </button>
              </li>
            ))}
          </ul>
          {total > people.length && <p className="text-xs text-muted">{t("The first {n} of {total}.", { n: people.length, total })}</p>}
        </>
      )}
    </Dialog>
  );
}
