import { getShop, shopKeys, shopWebhookSecret } from "@/lib/shop/connection";
import { shopConnector } from "@/lib/shop/connectors";
import { deleteOrder, deleteProduct, saveOrder, saveProduct } from "@/lib/shop/sync";

const MAX = 1_000_000;
const answer = (status: number) => new Response(null, { status });

/** The connected shop calls this when an order or a product is made or changed. Only a correctly signed call is believed. */
export async function POST(req: Request): Promise<Response> {
  if (Number(req.headers.get("content-length") ?? 0) > MAX) return answer(413);
  const raw = await req.text();
  if (raw.length > MAX) return answer(413);
  const shop = await getShop();
  const hooks = shop ? shopConnector(shop.kind).webhooks : undefined;
  const secret = await shopWebhookSecret();
  if (!shop || !hooks || !secret || !hooks.verify(raw, req.headers, secret)) return answer(401);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return answer(200); // WooCommerce's first hello is not JSON
  }
  try {
    const change = hooks.parse(req.headers, body, await shopKeys(shop));
    if (!change) return answer(200);
    if ("remove" in change) await (change.kind === "order" ? deleteOrder(change.remove) : deleteProduct(change.remove));
    else if (change.kind === "order") await saveOrder(change.item);
    else await saveProduct(change.item);
  } catch (e) {
    console.error("[shop] webhook failed", e instanceof Error ? e.message : e);
    return answer(500); // the shop tries again later
  }
  return answer(200);
}
