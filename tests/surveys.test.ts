// A question in an email, answered with one click.
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { contacts, sends, surveyAnswers } from "@/db/schema";
import { stopBoss } from "@/lib/queue";
import { signToken } from "@/lib/crypto";
import { createCampaign, updateCampaign } from "@/lib/campaigns/service";
import { parseBlocks, parsePageBlocks } from "@/lib/email/blocks";
import { personalFields, sampleHtml } from "@/lib/email/merge";
import { htmlToText, renderBlocks } from "@/lib/email/render";
import { replyOf } from "@/lib/email/survey-links";
import type { Survey } from "@/lib/surveys/types";
import { prepareForRecipient } from "@/lib/email/tracking";
import { answerSurvey, readAnswerLink, surveyResults } from "@/lib/surveys/service";
import { POST } from "@/app/api/surveys/[token]/route";
import { resetSiteLimits } from "@/lib/site/limit";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";

afterAll(stopBoss);
beforeEach(async () => {
  await resetDb();
  resetSiteLimits();
});

const nps = { id: "b.1", type: "survey", question: "Would you recommend us?", kind: "nps", field: "recommend" };
const choice = { id: "b2", type: "survey", question: "What next?", kind: "choice", options: ["Tea", "Cups & mugs"] };
const token = (send: string, block: string, n: number, all: unknown[] = [nps, choice]) => signToken({ k: "q", s: send, l: replyOf(parseBlocks(all).find((b) => b.id === block) as Survey, n) ?? "" });
async function sent(blocks: unknown[], email = "a@example.com") {
  const c = await createCampaign("Ask");
  await updateCampaign(c.id, { mode: "blocks", blocks: parseBlocks(blocks) });
  return { c, ...(await more(c.id, email)) };
}
async function more(campaignId: string, email: string) {
  const person = await makeContact({ email });
  const [send] = await db.insert(sends).values({ campaignId, contactId: person.id, email, status: "sent" }).returning();
  return { person, send };
}
const rows = () => db.select().from(surveyAnswers);

describe("the block", () => {
  it("needs two answers to choose from, and belongs to emails", () => {
    expect(() => parseBlocks([{ ...choice, options: ["Tea"] }])).toThrow(/two answers/);
    expect(() => parseBlocks([{ ...nps, field: "My Field" }])).toThrow();
    expect(() => parseBlocks([{ id: "f", type: "form", form: randomUUID() }])).toThrow(/landing page/);
    expect(() => parsePageBlocks([nps])).toThrow(/same for everyone/);
    expect(() => parsePageBlocks([{ id: "c", type: "columns", columns: [[{ id: "p", type: "products", source: "cart" }], []] }])).toThrow(/same for everyone/);
    expect(parsePageBlocks([{ id: "f", type: "form", form: randomUUID() }])).toHaveLength(1);
  });

  it("gives everyone links of their own, one for each answer, also in plain text", async () => {
    const stars = { id: "s", type: "survey", question: "How was it?", kind: "stars" };
    const html = await renderBlocks(parseBlocks([nps, choice, stars]), {});
    const email = prepareForRecipient({ html, subject: "Hi", contact: { email: "a@example.com", fields: {} }, sendId: "send-1", linkIds: new Map(), base: "https://mail.example.com" });
    const links = [...email.html.matchAll(/https:\/\/mail\.example\.com\/q\/([\w.-]+)/g)].map((m) => readAnswerLink(m[1]));
    expect(links.filter((l) => l?.block === "b.1").map((l) => l!.n)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(links.filter((l) => l?.block === "b2").map((l) => l!.n)).toEqual([0, 1]);
    expect(links.filter((l) => l?.block === "s").map((l) => l!.n)).toEqual([1, 2, 3, 4, 5]);
    expect(links.every((l) => l?.sendId === "send-1")).toBe(true);
    expect(email.html).not.toContain("{{");
    expect(email.text.match(/\/q\//g)).toHaveLength(18);
    // For the owner it is not a personal field, and the preview leads nowhere.
    expect(personalFields("", html)).toEqual({ used: [], inLinks: [] });
    expect(sampleHtml(html)).not.toContain("{{");
    expect(htmlToText(html)).toContain("Would you recommend us?");
  });
});

describe("answering", () => {
  it("keeps one answer for each email and question, and changes it with a later click", async () => {
    const { c, person, send } = await sent([nps, choice]);
    expect(await answerSurvey(token(send.id, "b.1", 3))).toMatchObject({ ok: true, question: nps.question, label: "3" });
    await answerSurvey(token(send.id, "b.1", 3), "Too slow\u0000{{email}}");
    expect(await answerSurvey(token(send.id, "b.1", 9))).toMatchObject({ ok: true, label: "9", words: "Too slow { {email}}" });
    await answerSurvey(token(send.id, "b2", 1));
    const kept = await rows();
    expect(kept).toHaveLength(2);
    expect(kept.find((r) => r.block === "b.1")).toMatchObject({ score: 9, campaignId: c.id, contactId: person.id, words: "Too slow { {email}}", kind: "nps" });
    expect(kept.find((r) => r.block === "b2")).toMatchObject({ score: 1, label: "Cups & mugs" });
    // Only where the owner said so.
    expect((await db.select().from(contacts))[0].fields).toEqual({ survey_recommend: "9" });
  });

  it("refuses what was never asked", async () => {
    const { send } = await sent([nps, choice]);
    for (const t of [token(send.id, "b.1", 11), token(send.id, "b2", 2), token(randomUUID(), "b.1", 1), token("test", "b.1", 1), signToken({ k: "c", s: send.id, l: "b.1.1" }), "x.y"]) expect((await answerSurvey(t)).ok).toBe(false);
    expect(await rows()).toHaveLength(0);
  });

  it("a link keeps its meaning after the email is changed", async () => {
    const { c, send } = await sent([choice]);
    const tea = token(send.id, "b2", 0);
    await updateCampaign(c.id, { blocks: parseBlocks([{ ...choice, options: ["Coffee", "Tea"] }]) });
    expect(await answerSurvey(tea)).toMatchObject({ question: "What next?", label: "Tea" });
    await updateCampaign(c.id, { blocks: parseBlocks([{ id: "t", type: "text", text: "Hi" }]) });
    expect(await answerSurvey(tea)).toMatchObject({ ok: true, label: "Tea" });
    expect((await surveyResults(c.id))[0]).toMatchObject({ question: "What next?", answers: 1, counts: [{ label: "Tea", n: 1 }] });
  });

  it("the endpoint answers, and stays calm about nonsense", async () => {
    const { send } = await sent([nps]);
    const call = (t: string, body: string) => POST(new Request("http://x/", { method: "POST", body }), { params: Promise.resolve({ token: t }) });
    expect((await call(token(send.id, "b.1", 10), "{}")).status).toBe(200);
    expect((await call(token(send.id, "b.1", 10), JSON.stringify({ words: "Nice" }))).status).toBe(200);
    expect((await rows())[0]).toMatchObject({ score: 10, words: "Nice" });
    expect((await call("nonsense", "{}")).status).toBe(404);
    expect((await call(token(send.id, "b.1", 10), "x".repeat(20_000))).status).toBe(400);
  });
});

describe("the results", () => {
  it("count what people said, with the score and their words", async () => {
    const { c, send } = await sent([nps, choice]);
    await answerSurvey(token(send.id, "b.1", 10), "Lovely");
    for (const [i, n] of [9, 7, 2].entries()) await answerSurvey(token((await more(c.id, `p${i}@example.com`)).send.id, "b.1", n));
    const [a, b] = await surveyResults(c.id);
    expect(a).toMatchObject({ question: nps.question, kind: "nps", answers: 4, score: 25 });
    expect(a.counts.find((x) => x.label === "7")?.n).toBe(1);
    expect(a.counts).toHaveLength(11);
    expect(a.words).toMatchObject([{ words: "Lovely", label: "10", email: "a@example.com" }]);
    // Asked, and nobody answered yet.
    expect(b).toMatchObject({ question: choice.question, answers: 0, score: null, counts: [{ label: "Tea", n: 0 }, { label: "Cups & mugs", n: 0 }] });
  });
  it("is empty for an email that asks nothing", async () => {
    const { c } = await sent([{ id: "t", type: "text", text: "Hi" }]);
    expect(await surveyResults(c.id)).toEqual([]);
  });
});
