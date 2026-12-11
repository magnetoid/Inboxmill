import { identifyByToken, recordEvent, type SiteEventKind } from "@/lib/site/events";
import { allowCaller, CORS, readSmallJson } from "@/lib/site/limit";

const done = (status = 204) => new Response(null, { status, headers: CORS });

/** One thing a visitor did on the shop's site. Says nothing back: a bad event and a good one look the same. */
export async function POST(req: Request): Promise<Response> {
  if (!allowCaller("event", req, 120)) return done(429);
  const body = await readSmallJson(req).catch(() => null);
  if (body === "too-large") return done(413);
  if (!body) return done();
  try {
  const visitorId = String(body.v ?? "");
  // The token from an email link comes first, so this very event already belongs to the contact.
  if (typeof body.im === "string") await identifyByToken(visitorId, body.im);
  await recordEvent({ visitorId, kind: String(body.kind) as SiteEventKind, url: String(body.url ?? ""), title: typeof body.title === "string" ? body.title : undefined, product: body.product, formId: typeof body.form === "string" ? body.form : undefined, variant: body.side, timeZone: body.tz });
  } catch (e) {
    console.error("[site] event failed", e instanceof Error ? e.message : e);
  }
  return done();
}

export const OPTIONS = async () => done();
