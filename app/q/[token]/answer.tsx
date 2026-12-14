"use client";

import { useCallback, useEffect, useState } from "react";
import { useT } from "@/components/i18n";
import { WORDS_MAX } from "@/lib/surveys/types";

const send = async (token: string, body: object) => (await fetch(`/api/surveys/${token}`, { method: "POST", body: JSON.stringify(body) })).ok;

/** Sends the answer once the page runs, then asks for a few words. */
export function Answer({ token, question, kind, label }: { token: string; question: string; kind: "nps" | "stars" | "choice"; label: string }) {
  const t = useT();
  const [kept, setKept] = useState<"no" | "yes" | "failed">("no");
  const [words, setWords] = useState("");
  const [told, setTold] = useState<"no" | "going" | "yes" | "failed">("no");
  const keep = useCallback(() => send(token, {}).then((ok) => setKept(ok ? "yes" : "failed"), () => setKept("failed")), [token]);
  useEffect(() => void keep(), [keep]);
  const answer = kind === "nps" ? t("{n} of 10", { n: label }) : kind === "stars" ? t("{n} of 5 stars", { n: label }) : label;
  return (
    <>
      <p className="text-center text-sm text-muted">{question}</p>
      <p className="mt-1 break-words text-center font-display text-3xl font-semibold">{answer}</p>
      <div aria-live="polite">
        {kept === "no" && <p className="mt-4 text-center text-muted">{t("One moment…")}</p>}
        {kept === "failed" && (
          <div className="mt-4 text-center">
            <p className="text-stamp">{t("Your answer did not reach us.")}</p>
            <button type="button" onClick={() => (setKept("no"), void keep())} className="mt-3 h-11 rounded-lg bg-blue px-5 font-semibold text-white">
              {t("Try again")}
            </button>
          </div>
        )}
        {kept === "yes" && <p className="mt-4 text-center font-medium">{told === "yes" ? t("Thank you. We read every word.") : t("Thank you, we have your answer.")}</p>}
      </div>
      {kept === "yes" && told !== "yes" && (
        <form
          className="mt-6 border-t border-line pt-6"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!words.trim()) return;
            setTold("going");
            setTold((await send(token, { words }).catch(() => false)) ? "yes" : "failed");
          }}
        >
          <label className="block text-sm font-medium">
            {t("Would you like to add something?")}
            <textarea value={words} maxLength={WORDS_MAX} rows={4} onChange={(e) => setWords(e.target.value)} className="mt-2 w-full rounded-lg border border-line bg-surface px-3 py-2.5 text-[15px] font-normal" />
          </label>
          {told === "failed" && <p role="alert" className="mt-2 text-sm text-stamp">{t("Something went wrong. Try again.")}</p>}
          <button disabled={told === "going" || !words.trim()} className="mt-3 h-11 w-full rounded-lg bg-blue px-5 font-semibold text-white disabled:opacity-50">
            {t("Send")}
          </button>
        </form>
      )}
    </>
  );
}
