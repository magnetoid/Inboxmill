"use client";

import { useRef, useState } from "react";
import type { FormQuiz } from "@/db/schema";
import { Panel } from "@/components/ui";
import { useT } from "@/components/i18n";
import { MAX_ANSWERS, MAX_QUESTIONS } from "@/lib/site/form-content";
import { findProductsAction } from "../actions";
import { field, quiet } from "../styles";

const MAX_PRODUCTS = 6;
const label = "mb-1 block text-[13px] font-medium";
type Question = FormQuiz["questions"][number];

/** What the names of the contact fields with answers start with. */
const KEPT_AS = "quiz_";

/** A few questions before the email, and products that fit the answers after it. */
export function QuizPanel({ value, onChange, start, names }: { value: FormQuiz | null; onChange: (q: FormQuiz | null) => void; start: FormQuiz; /** The names of products that are chosen already. */ names: Record<string, string> }) {
  const t = useT();
  const [known, setKnown] = useState(names);
  const questions = value?.questions ?? [];
  const put = (list: Question[]) => onChange({ ...value!, questions: list });
  const setQ = (i: number, q: Partial<Question>) => put(questions.map((x, j) => (j === i ? { ...x, ...q } : x)));
  const setO = (i: number, n: number, o: Partial<Question["options"][number]>) => setQ(i, { options: questions[i].options.map((x, j) => (j === n ? { ...x, ...o } : x)) });
  const freeKey = () => {
    let n = questions.length + 1;
    while (questions.some((q) => q.key === `question_${n}`)) n++;
    return `question_${n}`;
  };
  return (
    <Panel title={t("Quiz")}>
      <label className="flex items-start gap-2 text-[13px]">
        <input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked ? start : null)} className="mt-0.5 accent-blue" />
        <span>
          {t("Ask a few questions first, and suggest products at the end")}
          <span className="block text-xs text-muted">{t("The answers are kept on the contact, so filters and emails can use them.")}</span>
        </span>
      </label>
      {value && (
        <div className="mt-4 space-y-5">
          {questions.map((q, i) => (
            <fieldset key={i} className="space-y-3 rounded-xl border border-line p-3">
              <legend className="px-1 text-xs font-semibold text-muted">{t("Question {n}", { n: i + 1 })}</legend>
              <input aria-label={t("Question {n}", { n: i + 1 })} value={q.text} maxLength={160} onChange={(e) => setQ(i, { text: e.target.value })} className={field} />
              <ul className="space-y-3">
                {q.options.map((o, n) => (
                  <li key={n} className="space-y-1.5">
                    <div className="flex items-center gap-2">
                      <input aria-label={t("Answer {n} to question {q}", { n: n + 1, q: i + 1 })} value={o.label} maxLength={60} onChange={(e) => setO(i, n, { label: e.target.value })} className={field} />
                      <button type="button" disabled={q.options.length <= 2} aria-label={t("Remove answer {n} to question {q}", { n: n + 1, q: i + 1 })} onClick={() => setQ(i, { options: q.options.filter((_, j) => j !== n) })} className="text-xs font-semibold text-stamp hover:underline disabled:opacity-40">
                        {t("Remove")}
                      </button>
                    </div>
                    <Products
                      ids={o.products ?? []}
                      names={known}
                      about={o.label}
                      onAdd={(p) => {
                        setKnown((k) => ({ ...k, [p.id]: p.name }));
                        setO(i, n, { products: [...(o.products ?? []), p.id] });
                      }}
                      onRemove={(id) => setO(i, n, { products: (o.products ?? []).filter((x) => x !== id) })}
                    />
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap items-center justify-between gap-2">
                {q.options.length < MAX_ANSWERS ? (
                  <button type="button" className={quiet} onClick={() => setQ(i, { options: [...q.options, { label: "" }] })}>
                    {t("Add an answer")}
                  </button>
                ) : (
                  <span />
                )}
                <button type="button" disabled={questions.length <= 1} onClick={() => put(questions.filter((_, j) => j !== i))} className="text-xs font-semibold text-stamp hover:underline disabled:opacity-40">
                  {t("Remove question")}
                </button>
              </div>
              <label className="block">
                <span className="mb-1 block text-xs font-medium">{t("Kept on the contact as")}</span>
                <span className="flex items-center gap-1 text-[13px] text-muted">
                  <code>{KEPT_AS}</code>
                  <input value={q.key} maxLength={30} onChange={(e) => setQ(i, { key: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_") })} className={field} />
                </span>
              </label>
            </fieldset>
          ))}
          {questions.length < MAX_QUESTIONS && (
            <button type="button" className={quiet} onClick={() => put([...questions, { key: freeKey(), text: "", options: [{ label: "" }, { label: "" }] }])}>
              {t("Add a question")}
            </button>
          )}
          <label className="block">
            <span className={label}>{t("Above the email field")}</span>
            <input value={value.ask ?? ""} maxLength={120} placeholder={start.ask} onChange={(e) => onChange({ ...value, ask: e.target.value })} className={field} />
          </label>
          <label className="block">
            <span className={label}>{t("Above the result")}</span>
            <input value={value.result ?? ""} maxLength={120} placeholder={start.result} onChange={(e) => onChange({ ...value, result: e.target.value })} className={field} />
          </label>
          <p className="text-xs text-muted">{t("The result is up to three products, those the answers point to most. Answers without products lead to your best sellers.")}</p>
        </div>
      )}
    </Panel>
  );
}

function Products({ ids, names, about, onAdd, onRemove }: { ids: string[]; names: Record<string, string>; about: string; onAdd: (p: { id: string; name: string }) => void; onRemove: (id: string) => void }) {
  const t = useT();
  const [found, setFound] = useState<{ id: string; name: string }[] | null>(null);
  const [text, setText] = useState("");
  const asked = useRef(0);
  const look = async (q: string) => {
    setText(q);
    const mine = ++asked.current;
    if (!q.trim()) return setFound(null);
    const r = await findProductsAction(q);
    if (mine === asked.current) setFound(r);
  };
  const left = (found ?? []).filter((p) => !ids.includes(p.id));
  return (
    <div className="pl-3">
      {ids.length > 0 && (
        <ul className="mb-1.5 flex flex-wrap gap-1.5">
          {ids.map((id) => {
            const name = names[id] ?? t("A product that is gone");
            return (
              <li key={id}>
                <button type="button" aria-label={t("Remove {name}", { name })} onClick={() => onRemove(id)} className="inline-flex min-h-7 items-center gap-1.5 rounded-full bg-mist px-3 text-left text-xs font-medium hover:bg-line">
                  {name} <span aria-hidden>×</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {ids.length < MAX_PRODUCTS && (
        <>
          <input type="search" value={text} placeholder={t("Find a product this answer points to")} aria-label={t("Find a product for “{answer}”", { answer: about })} onChange={(e) => void look(e.target.value)} className="h-8 w-full rounded-lg border border-line bg-surface px-3 text-xs" />
          {found && (
            <ul className="mt-1 rounded-lg border border-line bg-surface py-1 text-xs">
              {left.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    className="block w-full px-3 py-1.5 text-left hover:bg-mist"
                    onClick={() => {
                      onAdd(p);
                      setText("");
                      setFound(null);
                    }}
                  >
                    {p.name}
                  </button>
                </li>
              ))}
              {!left.length && <li className="px-3 py-1.5 text-muted">{t("No other product with that name.")}</li>}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
