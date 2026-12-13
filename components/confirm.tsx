"use client";

import { useRouter } from "next/navigation";
import { createContext, use, useCallback, useEffect, useId, useRef, useState } from "react";
import { useT } from "@/components/i18n";
import { leavesPage, splitQuestion } from "@/lib/ui";

/** Asks before something is done: `text` is the question (and what follows from it), `action` the word on the button. `kind` is "danger" unless nothing is lost. */
type Ask = (text: string, action: string, kind?: "danger" | "plain") => Promise<boolean>;
type Question = { text: string; action: string; kind: "danger" | "plain"; answer: (yes: boolean) => void };

const ConfirmContext = createContext<Ask>(async () => false);
export const useConfirm = () => use(ConfirmContext);

export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const [question, setQuestion] = useState<Question | null>(null);
  const ask = useCallback<Ask>(
    (text, action, kind = "danger") =>
      new Promise((resolve) =>
        setQuestion((before) => {
          // Only one question at a time: one that was still open counts as a no.
          before?.answer(false);
          return { text, action, kind, answer: resolve };
        }),
      ),
    [],
  );
  return (
    <ConfirmContext value={ask}>
      {children}
      {question && (
        <ConfirmBox
          question={question}
          onAnswer={(yes) => {
            question.answer(yes);
            setQuestion(null);
          }}
        />
      )}
    </ConfirmContext>
  );
}

function ConfirmBox({ question, onAnswer }: { question: Question; onAnswer: (yes: boolean) => void }) {
  const t = useT();
  const id = useId();
  const box = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const { title, body } = splitQuestion(question.text);
  // The browser's own modal dialog: it keeps the focus inside, sits above the other dialogs and gives the focus back.
  useEffect(() => {
    const el = box.current;
    el?.showModal();
    // Return or space pressed out of habit must not delete anything.
    cancel.current?.focus();
    return () => el?.close();
  }, []);
  return (
    <dialog
      ref={box}
      role="alertdialog"
      aria-labelledby={`${id}-title`}
      aria-describedby={body ? `${id}-body` : undefined}
      onCancel={(e) => {
        e.preventDefault();
        onAnswer(false);
      }}
      // Escape answers this question only; a dialog under it stays open.
      onKeyDown={(e) => e.key === "Escape" && e.stopPropagation()}
      onClick={(e) => e.target === e.currentTarget && onAnswer(false)}
      className="pop-in m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl bg-surface p-0 text-ink shadow-xl backdrop:bg-ink/40"
    >
      <div className="p-6">
        <h2 id={`${id}-title`} className="break-words font-display text-lg font-semibold leading-snug">{title}</h2>
        {body && <p id={`${id}-body`} className="mt-2 break-words text-[13.5px] text-muted">{body}</p>}
        <div className="mt-6 flex flex-wrap justify-end gap-2">
          <button ref={cancel} type="button" onClick={() => onAnswer(false)} className="inline-flex h-10 items-center rounded-lg border border-line bg-surface px-4 text-[13px] font-semibold hover:bg-mist">
            {t("Cancel")}
          </button>
          <button
            type="button"
            onClick={() => onAnswer(true)}
            className={`inline-flex h-10 items-center rounded-lg px-4 text-[13px] font-semibold text-white ${question.kind === "danger" ? "bg-stamp hover:bg-[#99301f]" : "bg-blue hover:bg-[#1b39c4]"}`}
          >
            {question.action}
          </button>
        </div>
      </div>
    </dialog>
  );
}

/** While `dirty`, asks before a link, a reload or closing the tab throws the changes away. */
export function useUnsaved(dirty: boolean) {
  const ask = useConfirm();
  const router = useRouter();
  const t = useT();
  useEffect(() => {
    if (!dirty) return;
    const unload = (e: BeforeUnloadEvent) => e.preventDefault();
    const click = (e: MouseEvent) => {
      const a = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>("a[href]") : null;
      const to = a && leavesPage(e, { href: a.href, target: a.target, download: a.hasAttribute("download") }, location.href);
      if (!to) return;
      e.preventDefault();
      e.stopPropagation();
      void ask(t("Leave without saving? Your changes on this page will be lost."), t("Leave without saving")).then((yes) => yes && router.push(to));
    };
    window.addEventListener("beforeunload", unload);
    // Before React sees the click, or the link would already be followed.
    window.addEventListener("click", click, true);
    return () => {
      window.removeEventListener("beforeunload", unload);
      window.removeEventListener("click", click, true);
    };
  }, [dirty, ask, router, t]);
}
