import { z } from "zod";
import { getHubSettings } from "@/lib/hub/settings";
import { addWishes, knownProducts, ownerOf, removeWishes, wishedIds } from "@/lib/hub/wishlist";
import { cleanProduct } from "@/lib/site/events";
import { allowCaller, CORS, readSmallJson } from "@/lib/site/limit";
import { isOwnSite } from "@/lib/site/sites";

const json = (status: number, body: object) => Response.json(body, { status, headers: { ...CORS, "cache-control": "no-store" } });
/** A place may name its product by address alone; the name only breaks ties. */
const named = (p: unknown) => cleanProduct(p && typeof p === "object" ? { name: "?", ...p } : null);
const ids = z.array(z.string().max(40)).max(200).catch([]);
const shape = z.object({ v: z.string().max(40).optional().catch(undefined), url: z.string().max(2000).catch(""), ask: z.array(z.unknown()).max(60).catch([]), add: ids, remove: ids });

/**
 * The wish list behind the buttons on the shop's pages. `ask` names the products a page shows; `known` says which of them the shop sells,
 * by Inboxmill's ids. `v` is the browser, sent only with consent: without it nothing is kept, and the list stays in the browser.
 */
export async function POST(req: Request): Promise<Response> {
  if (!allowCaller("wishlist", req, 120)) return json(429, { on: false });
  const body = await readSmallJson(req).catch(() => null);
  const p = shape.safeParse(body === "too-large" ? null : body);
  if (!p.success) return json(400, { on: false });
  try {
    const { v, url, ask, add, remove } = p.data;
    if (!(await getHubSettings()).on || !(await isOwnSite(url))) return json(200, { on: false });
    const owner = v ? await ownerOf(v) : null;
    if (owner) {
      await removeWishes(owner, remove);
      await addWishes(owner, add);
    }
    return json(200, { on: true, known: await knownProducts(ask.map(named)), items: owner ? await wishedIds(owner) : null });
  } catch (e) {
    console.error("[site] wish list failed", e instanceof Error ? e.message : e);
    return json(500, { on: false });
  }
}

export const OPTIONS = async () => new Response(null, { status: 204, headers: CORS });
