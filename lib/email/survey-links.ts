// How a survey block says where its answers lead, until each person's email gets links of its own. Server only: it uses Buffer.
// A link carries the whole answer and what was asked, so editing the email later does not change what an old link means.
import { answersOf, type Survey } from "@/lib/surveys/types";

export type Reply = { block: string; n: number; kind: Survey["kind"]; question: string; label: string; field?: string };
/** One answer of a survey, as its link carries it. Null when there is no such answer. */
export function replyOf(b: Pick<Survey, "id" | "kind" | "question" | "options" | "field">, n: number): string | null {
  const a = answersOf(b).find((x) => x.n === n);
  return a ? JSON.stringify([b.id, n, b.kind, b.question, a.label, b.field ?? ""]) : null;
}
export function readReply(s: string | undefined): Reply | null {
  try {
    const [block, n, kind, question, label, field] = JSON.parse(s ?? "") as unknown[];
    if (typeof block !== "string" || !Number.isInteger(n) || !["nps", "stars", "choice"].includes(kind as string) || typeof question !== "string" || typeof label !== "string") return null;
    return { block, n: n as number, kind: kind as Reply["kind"], question, label, field: typeof field === "string" && field ? field : undefined };
  } catch {
    return null;
  }
}

/** The link of one answer of a survey block. Filled in by lib/email/tracking.ts. */
export const surveyTag = (b: Survey, n: number) => `{{survey.${Buffer.from(replyOf(b, n) ?? "").toString("base64url")}}}`;
/** Puts the links in their place. */
export const fillSurveyLinks = (html: string, link: (reply: string) => string) => html.replace(/\{\{survey\.([\w-]+)\}\}/g, (_, reply: string) => link(Buffer.from(reply, "base64url").toString("utf8")));
