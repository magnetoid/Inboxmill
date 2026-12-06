import { identifyByToken, recordEvent, type SiteEventKind } from "@/lib/site/events";
import { allowIp, callerIp, CORS, readSmallJson } from "@/lib/site/limit";

const done = (status = 204) => new Response(null, { status, headers: CORS });

/** One thing a visitor did on the shop's site. Says nothing back: a bad event and a good one look the same. */
export async function POST(req: Request): Promise<Response> {
  if (!allowIp("event", callerIp(req), 120)) return done(429);
  const body = await readSmallJson(req);
  if (body === "too-large") return done(413);
  if (!body) return done();
  const visitorId = String(body.v ?? "");
  // The token from an email link comes first, so this very event already belongs to the contact.
  if (typeof body.im === "string") await identifyByToken(visitorId, body.im);
  await recordEvent({ visitorId, kind: String(body.kind) as SiteEventKind, url: String(body.url ?? ""), title: typeof body.title === "string" ? body.title : undefined, product: body.product, formId: typeof body.form === "string" ? body.form : undefined });
  return done();
}

export const OPTIONS = async () => done();
