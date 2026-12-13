import { siteReviews } from "@/lib/reviews/site";
import { allowCaller, CORS } from "@/lib/site/limit";

export const dynamic = "force-dynamic";
const json = (status: number, body: object, cache: string) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "content-type": "application/json", "cache-control": cache } });

/** Published reviews of one product, for the website script. The page says which product: its SKU or id, its address, its name. */
export async function GET(req: Request): Promise<Response> {
  if (!allowCaller("reviews", req, 120)) return json(429, { error: "Too many requests. Wait a minute." }, "no-store");
  const q = new URL(req.url).searchParams;
  const get = (k: string, most: number) => q.get(k)?.replace(/\u0000/g, "").slice(0, most) || undefined;
  const page = Math.min(1000, Math.max(1, Math.floor(Number(q.get("page"))) || 1));
  const found = await siteReviews({ id: get("id", 200), url: get("url", 2000), name: get("name", 300) }, page);
  return json(200, found ?? { count: 0 }, "public, max-age=60");
}

export const OPTIONS = async () => new Response(null, { status: 204, headers: CORS });
