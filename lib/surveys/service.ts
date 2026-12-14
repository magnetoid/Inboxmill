// Questions in emails. The link of each answer is signed for one email, so only whoever has that email can answer.
import { and, desc, eq, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, contacts, sends, surveyAnswers } from "@/db/schema";
import { blocksOfB } from "@/lib/campaigns/service";
import { verifyToken } from "@/lib/crypto";
import type { Block } from "@/lib/email/blocks";
import { everyBlock } from "@/lib/email/tree";
import { plainWords } from "@/lib/text";
import { answersOf, WORDS_MAX, type Survey } from "./types";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const surveysIn = (blocks: Block[]) => everyBlock(blocks).filter((b): b is Survey => b.type === "survey");

export function readAnswerLink(token: string): { sendId: string; block: string; answer: number } | null {
  const t = verifyToken(token);
  const x = t?.k === "q" ? /^([\s\S]+)\.(\d{1,2})$/.exec(t.l ?? "") : null;
  return x ? { sendId: t!.s, block: x[1], answer: Number(x[2]) } : null;
}

/** What a link answers, as the email asks it. Null when the link leads nowhere, such as one from a test. */
export async function surveyBehind(token: string) {
  const link = readAnswerLink(token);
  if (!link || !UUID.test(link.sendId)) return null;
  const [row] = await db.select({ send: sends, campaign: campaigns }).from(sends).innerJoin(campaigns, eq(campaigns.id, sends.campaignId)).where(eq(sends.id, link.sendId));
  if (!row) return null;
  const side = row.send.variant ?? (row.campaign.abTest ? row.campaign.abWinner : null);
  const blocks = (side === "b" && blocksOfB(row.campaign as never)) || (row.campaign.blocks as Block[]);
  const block = surveysIn(blocks).find((b) => b.id === link.block);
  const answer = block && answersOf(block).find((a) => a.n === link.answer);
  return block && answer ? { send: row.send, block, answer } : null;
}

export type Answered = { ok: true; question: string; kind: Survey["kind"]; label: string; words: string } | { ok: false };

/** Keeps the answer behind a link. A later one takes its place; words already written stay unless new ones come. */
export async function answerSurvey(token: string, words?: unknown): Promise<Answered> {
  const hit = await surveyBehind(token);
  if (!hit) return { ok: false };
  const { send, block, answer } = hit;
  const said = typeof words === "string" ? plainWords(words, WORDS_MAX, true) : undefined;
  const now = { question: block.question, kind: block.kind, score: answer.n, label: answer.label, answeredAt: new Date(), ...(said === undefined ? {} : { words: said }) };
  const row = await db.transaction(async (tx) => {
    const [r] = await tx
      .insert(surveyAnswers)
      .values({ sendId: send.id, campaignId: send.campaignId, contactId: send.contactId, block: block.id, ...now })
      .onConflictDoUpdate({ target: [surveyAnswers.sendId, surveyAnswers.block], set: now })
      .returning();
    if (block.field && send.contactId) await tx.update(contacts).set({ fields: sql`${contacts.fields} || ${JSON.stringify({ [`survey_${block.field}`]: answer.label })}::jsonb` }).where(eq(contacts.id, send.contactId));
    return r;
  });
  return { ok: true, question: row.question, kind: block.kind, label: row.label, words: row.words };
}

export type SurveyResult = {
  block: string;
  question: string;
  kind: Survey["kind"];
  answers: number;
  /** nps: from -100 to 100. stars: the average. choice, or no answers: null. */
  score: number | null;
  counts: { label: string; n: number }[];
  /** The newest words people wrote. */
  words: { words: string; label: string; email: string | null; contactId: string | null; at: Date }[];
};

/** What people answered in one email, one entry for each question. */
export async function surveyResults(campaignId: string): Promise<SurveyResult[]> {
  if (!UUID.test(campaignId)) return [];
  const [c] = await db.select().from(campaigns).where(eq(campaigns.id, campaignId));
  if (!c) return [];
  const counted = await db.select({ block: surveyAnswers.block, question: surveyAnswers.question, kind: surveyAnswers.kind, score: surveyAnswers.score, label: surveyAnswers.label, n: sql<number>`count(*)::int` }).from(surveyAnswers).where(eq(surveyAnswers.campaignId, campaignId)).groupBy(surveyAnswers.block, surveyAnswers.question, surveyAnswers.kind, surveyAnswers.score, surveyAnswers.label);
  type Asked = Pick<Survey, "id" | "question" | "kind" | "options">;
  const same = (a: Pick<Asked, "id" | "question" | "kind">, b: Pick<Asked, "id" | "question" | "kind">) => a.id === b.id && a.question === b.question && a.kind === b.kind;
  const asked: Asked[] = [];
  for (const s of surveysIn([...(c.blocks as Block[]), ...(blocksOfB(c as never) ?? [])])) if (!asked.some((x) => same(x, s))) asked.push(s);
  // A flow's email that asked something else before: what was answered then is still shown.
  for (const r of counted) {
    const old = { id: r.block, question: r.question, kind: r.kind as Survey["kind"], options: [] };
    if (!asked.some((x) => same(x, old))) asked.push(old);
  }
  return Promise.all(
    asked.map(async (s) => {
      const mine = counted.filter((r) => same({ id: r.block, question: r.question, kind: r.kind as Survey["kind"] }, s));
      const answers = mine.reduce((sum, r) => sum + r.n, 0);
      const labels = [...new Set([...answersOf(s).map((a) => a.label), ...mine.map((r) => r.label)])];
      const share = (from: number, to: number) => mine.reduce((sum, r) => sum + (r.score >= from && r.score <= to ? r.n : 0), 0) / answers;
      const words = await db
        .select({ words: surveyAnswers.words, label: surveyAnswers.label, email: contacts.email, contactId: surveyAnswers.contactId, at: surveyAnswers.answeredAt })
        .from(surveyAnswers)
        .leftJoin(contacts, eq(contacts.id, surveyAnswers.contactId))
        .where(and(eq(surveyAnswers.campaignId, campaignId), eq(surveyAnswers.block, s.id), eq(surveyAnswers.question, s.question), eq(surveyAnswers.kind, s.kind), ne(surveyAnswers.words, "")))
        .orderBy(desc(surveyAnswers.answeredAt), surveyAnswers.id)
        .limit(50);
      return {
        block: s.id,
        question: s.question,
        kind: s.kind,
        answers,
        score: !answers || s.kind === "choice" ? null : s.kind === "nps" ? Math.round((share(9, 10) - share(0, 6)) * 100) : Math.round((mine.reduce((sum, r) => sum + r.score * r.n, 0) / answers) * 10) / 10,
        counts: labels.map((label) => ({ label, n: mine.filter((r) => r.label === label).reduce((sum, r) => sum + r.n, 0) })),
        words,
      };
    }),
  );
}
