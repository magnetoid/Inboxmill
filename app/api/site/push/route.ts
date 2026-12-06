import { savePushSubscription, vapidPublicKey } from "@/lib/channels/push";
import { allowCaller, CORS, readSmallJson } from "@/lib/site/limit";

const done = (status = 204) => new Response(null, { status, headers: CORS });

/** The key a browser needs before it can agree to notifications. */
export async function GET(): Promise<Response> {
  try {
    return new Response(JSON.stringify({ key: await vapidPublicKey() }), { headers: { ...CORS, "content-type": "application/json", "cache-control": "public, max-age=300" } });
  } catch (e) {
    console.error("[site] push key failed", e instanceof Error ? e.message : e);
    return done(503);
  }
}

/** A browser on the shop's site agreed to notifications. Says nothing back: a refused one and a kept one look the same. */
export async function POST(req: Request): Promise<Response> {
  if (!allowCaller("subscribe", req, 10)) return done(429);
  const body = await readSmallJson(req).catch(() => null);
  if (body === "too-large") return done(413);
  if (!body) return done();
  try {
    await savePushSubscription({ visitorId: body.v, url: body.url, subscription: body.sub });
  } catch (e) {
    console.error("[site] push signup failed", e instanceof Error ? e.message : e);
  }
  return done();
}

export const OPTIONS = async () => done();
