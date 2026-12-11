import { createHmac } from "node:crypto";
import { db } from "@/db";
import { orders, products, shops } from "@/db/schema";
import { getConnection, removeConnection, saveConnection, secretOf } from "@/lib/connectors/store";
import { env, getEnv } from "@/lib/env";
import { enqueue, JOBS } from "@/lib/queue";
import { normalizeShopUrl, NOT_A_SHOP, ShopError, wooClient, type ShopKeys } from "./woo";

export type Shop = typeof shops.$inferSelect;
const TOPICS = ["order.created", "order.updated", "order.deleted", "product.created", "product.updated", "product.deleted"] as const;
export const webhookUrl = () => `${env.APP_URL}/api/webhooks/shop`;

export async function getShop(): Promise<Shop | null> {
  const [row] = await db.select().from(shops).limit(1);
  return row ?? null;
}

/** For talking to the shop only. */
export async function shopKeys(s: Shop): Promise<ShopKeys> {
  const c = await getConnection("shop");
  if (!c || c.id !== s.connectionId) throw new ShopError("The keys for this shop are missing. Connect it again.");
  return { url: s.url, key: String(c.config.consumerKey ?? ""), secret: secretOf(c) };
}

/** The secret the shop signs its webhooks with. Made from this app's own secret, so it is never stored and survives reconnecting. */
const secretFor = (url: string) => createHmac("sha256", getEnv().APP_SECRET).update(`shop-webhook:${url}`).digest("base64url");
export async function shopWebhookSecret(): Promise<string | null> {
  const s = await getShop();
  return s ? secretFor(s.url) : null;
}

/** Asks the shop to tell Inboxmill about new and changed orders and products. False if the keys may not do that. */
async function registerWebhooks(keys: ShopKeys): Promise<boolean> {
  const woo = wooClient(keys);
  try {
    const existing = await woo.get<{ topic?: string; delivery_url?: string }[]>("/webhooks", { per_page: 100 });
    const have = new Set((Array.isArray(existing) ? existing : []).filter((h) => h.delivery_url === webhookUrl()).map((h) => h.topic));
    for (const topic of TOPICS) {
      if (!have.has(topic)) await woo.post("/webhooks", { name: `Inboxmill: ${topic}`, topic, delivery_url: webhookUrl(), secret: secretFor(keys.url), status: "active" });
    }
    return true;
  } catch {
    return false;
  }
}

/** Checks the keys against the shop, saves them, and starts the first copy. */
export async function connectShop(input: { url: string; key: string; secret: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  const n = normalizeShopUrl(input.url);
  if (!n.ok) return n;
  const key = String(input.key ?? "").trim();
  const secret = String(input.secret ?? "").trim();
  if (!key || !secret) return { ok: false, error: "Enter the consumer key and the consumer secret." };
  const keys = { url: n.url, key, secret };
  let currency = "EUR";
  try {
    const woo = wooClient(keys);
    if (!Array.isArray(await woo.get("/products", { per_page: 1 }))) return { ok: false, error: NOT_A_SHOP };
    const c = await woo.get<{ value?: unknown }>("/settings/general/woocommerce_currency").catch(() => null);
    if (c && typeof c.value === "string" && /^[A-Z]{3}$/.test(c.value)) currency = c.value;
  } catch (e) {
    return { ok: false, error: e instanceof ShopError ? e.message : "Could not reach the shop. Check the address." };
  }
  const webhooks = await registerWebhooks(keys);
  await db.transaction(async (tx) => {
    const [before] = await tx.select().from(shops).limit(1);
    await tx.delete(shops);
    const same = before?.url === n.url;
    if (before && !same) {
      // Another shop: its order and product numbers mean something else, so what the old shop gave us goes.
      await tx.delete(orders);
      await tx.delete(products);
    }
    const connection = await saveConnection({ kind: "shop", connector: "woocommerce", config: { url: n.url, consumerKey: key }, secret }, tx);
    // The same shop with new keys carries on where the copy was.
    await tx.insert(shops).values({ url: n.url, connectionId: connection.id, currency, webhooks, ...(same ? { productsCursor: before.productsCursor, ordersCursor: before.ordersCursor, productsPage: before.productsPage, ordersPage: before.ordersPage, lastSyncAt: before.lastSyncAt } : {}) });
  });
  await enqueue(JOBS.shopSync, {}).catch(() => {});
  return { ok: true };
}

/** Forgets the keys. Orders and products already copied stay. */
export async function disconnectShop(): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(shops);
    await removeConnection("shop", tx);
  });
}
