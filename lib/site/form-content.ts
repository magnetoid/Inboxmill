// Safe to import in browser code (no database imports).
import type { FormContent, FormGame } from "@/db/schema";
import { m } from "@/lib/i18n/translate";

// Not in a file for the browser only: the server reads it too.
export const KIND_LABEL: Record<string, string> = { popup: m("Popup"), slide_in: m("Slide-in"), bar: m("Bar"), embedded: m("Embedded"), stock: m("Back in stock") };
export type FormSide = "a" | "b";
export const MAX_PRIZES = 8;
export const MAX_QUESTIONS = 6;
export const MAX_ANSWERS = 6;
export const GAMES = ["wheel", "scratch", "gift"] as const satisfies readonly FormGame[];
/** The words after a signup that a new form starts with: one for when an email to confirm follows, one for when none does. */
export const THANKS = {
  list: { confirm: m("Thank you. Check your inbox to confirm."), done: m("Thank you. You are on the list.") },
  stock: { confirm: m("Thank you. If you are new here, check your inbox to confirm."), done: m("Thank you. We will write when it is back.") },
};
/** The content after "Confirm by email" was switched. Only the words a form starts with change, never the owner's own. `known`: those words in every language. */
export function withThanks<C extends FormContent>(c: C, confirm: boolean, known: { confirm: string; done: string }[]): C {
  const hit = known.find((k) => (confirm ? k.done : k.confirm) === c.success);
  return hit ? { ...c, success: confirm ? hit.confirm : hit.done } : c;
}

/** What the second step of a form is headed when the owner wrote nothing. Show it with `t(STEP_HEADING)`. */
export const STEP_HEADING = m("One more thing");

/** The content as a visitor's browser may see it: the prizes by name, without codes and odds, and the questions without what each answer leads to. */
export function publicContent(c: FormContent) {
  const { wheel, quiz, ...rest } = c;
  return {
    ...rest,
    ...(wheel ? { wheel: { game: wheel.game ?? "wheel", labels: wheel.prizes.map((p) => p.label) } } : {}),
    ...(quiz ? { quiz: { ask: quiz.ask, result: quiz.result, questions: quiz.questions.map((q) => ({ key: q.key, text: q.text, options: q.options.map((o) => o.label) })) } } : {}),
  };
}

/** The chance of each prize, in percent. */
export const odds = (prizes: { weight: number }[]): number[] => {
  const all = prizes.reduce((n, p) => n + p.weight, 0);
  return prizes.map((p) => (all ? (p.weight / all) * 100 : 0));
};

export type SideNumbers = { views: number; signups: number };
/**
 * Which version is ahead, once the difference is larger than chance usually makes it (19 times out of 20).
 * Null while it is too early to say.
 */
export function ahead(a: SideNumbers, b: SideNumbers): FormSide | null {
  if (a.views < 100 || b.views < 100) return null;
  const [pa, pb] = [a.signups / a.views, b.signups / b.views];
  const p = (a.signups + b.signups) / (a.views + b.views);
  const se = Math.sqrt(Math.max(0, p * (1 - p)) * (1 / a.views + 1 / b.views));
  if (!se || Math.abs(pa - pb) / se < 1.96) return null;
  return pa > pb ? "a" : "b";
}
