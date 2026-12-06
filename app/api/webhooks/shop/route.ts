import { shopWebhookSecret } from "@/lib/shop/connection";
import { removeOrder, removeProduct, storeOrder, storeProduct } from "@/lib/shop/sync";
import { verifyWebhook } from "@/lib/shop/woo";

const MAX = 1_000_000;
const answer = (status: number) => new Response(null, { status });

/** WooCommerce calls this when an order or a product is made or changed. Only a correctly signed call is believed. */
export async function POST(req: Request): Promise<Response> {
  if (Number(req.headers.get("content-length") ?? 0) > MAX) return answer(413);
  const raw = await req.text();
  if (raw.length > MAX) return answer(413);
  const secret = await shopWebhookSecret();
  if (!secret || !verifyWebhook(raw, req.headers.get("x-wc-webhook-signature"), secret)) return answer(401);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return answer(200); // the shop's first hello is not JSON
  }
  const topic = req.headers.get("x-wc-webhook-topic") ?? "";
  try {
    if (topic === "order.deleted") await removeOrder(body);
    else if (topic === "product.deleted") await removeProduct(body);
    else if (topic.startsWith("order.")) await storeOrder(body);
    else if (topic.startsWith("product.")) await storeProduct(body);
  } catch (e) {
    console.error("[shop] webhook failed", e instanceof Error ? e.message : e);
    return answer(500); // the shop tries again later
  }
  return answer(200);
}
