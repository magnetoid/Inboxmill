// What a survey block asks and how an answer reads. Safe to import in browser code.
import type { Block } from "@/lib/email/blocks";

export type Survey = Extract<Block, { type: "survey" }>;
export const WORDS_MAX = 1000;

/** The answers of a survey, each with the number its link carries. Choices count from 0. */
export const answersOf = (b: Pick<Survey, "kind" | "options">): { n: number; label: string }[] =>
  b.kind === "choice" ? b.options.map((label, n) => ({ n, label })) : Array.from({ length: b.kind === "nps" ? 11 : 5 }, (_, i) => (b.kind === "nps" ? i : i + 1)).map((n) => ({ n, label: String(n) }));
