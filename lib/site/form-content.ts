// Safe to import in browser code (no database imports).
import type { FormContent } from "@/db/schema";
import { m } from "@/lib/i18n/translate";

export type FormSide = "a" | "b";
export const MAX_PRIZES = 8;
/** What the second step of a form is headed when the owner wrote nothing. Show it with `t(STEP_HEADING)`. */
export const STEP_HEADING = m("One more thing");

/** The content as a visitor's browser may see it: the prizes by name, without codes and odds. */
export function publicContent(c: FormContent) {
  const { wheel, ...rest } = c;
  return { ...rest, ...(wheel ? { wheel: { labels: wheel.prizes.map((p) => p.label) } } : {}) };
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
