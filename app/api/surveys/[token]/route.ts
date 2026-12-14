import { allowCaller, readSmallJson } from "@/lib/site/limit";
import { answerSurvey } from "@/lib/surveys/service";

const json = (status: number, body: object) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

/** The answer behind a link in someone's email, sent by the page it opens. `words`: what they wrote to it. */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  if (!allowCaller("survey", req, 60)) return json(429, { ok: false });
  const body = await readSmallJson(req);
  if (!body || body === "too-large") return json(400, { ok: false });
  const r = await answerSurvey((await params).token, body.words);
  return r.ok ? json(200, { ok: true }) : json(404, { ok: false });
}
