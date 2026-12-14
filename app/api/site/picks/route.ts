import { z } from "zod";
import { SITE_SOURCES } from "@/lib/shop/personal";
import { allowCaller, CORS, readSmallJson } from "@/lib/site/limit";
import { sitePicks } from "@/lib/site/picks";

const json = (status: number, body: object) => Response.json(body, { status, headers: { ...CORS, "cache-control": "no-store" } });
const shape = z.object({
  v: z.string().max(40).optional().catch(undefined),
  url: z.string().max(2000),
  about: z.unknown().optional(),
  places: z.array(z.object({ source: z.enum(SITE_SOURCES), max: z.number().int().min(1).max(12) })).min(1).max(6),
});

/** Products for the places on a page that ask for them. `v` is the browser, sent only with consent. */
export async function POST(req: Request): Promise<Response> {
  if (!allowCaller("picks", req, 120)) return json(429, { places: [] });
  const body = await readSmallJson(req).catch(() => null);
  const p = shape.safeParse(body === "too-large" ? null : body);
  if (!p.success) return json(400, { places: [] });
  try {
    return json(200, { places: await sitePicks({ url: p.data.url, visitorId: p.data.v, about: p.data.about, places: p.data.places }) });
  } catch (e) {
    console.error("[site] product picks failed", e instanceof Error ? e.message : e);
    return json(500, { places: [] });
  }
}

export const OPTIONS = async () => new Response(null, { status: 204, headers: CORS });
