import { createHmac } from "node:crypto";
import { db } from "@/db";
import { orders, products, reviews, settings, shops } from "@/db/schema";
import { eq, sql } from "drizzle-orm";
import { getConnection, removeConnection, saveConnection, secretOf } from "@/lib/connectors/store";
import { getEnv } from "@/lib/env";
import { publicUrl } from "@/lib/workspace/context";
import { enqueue, JOBS } from "@/lib/queue";
import { shopConnector } from "./connectors";
import { isPlatform, ShopError, webAddress, type ShopKeys, type ShopPlatform } from "./types";
import { m } from "@/lib/i18n/translate";

export type Shop = typeof shops.$inferSelect;
export const webhookUrl = () => publicUrl("/api/webhooks/shop");

export async function getShop(): Promise<Shop | null> {
  const [row] = await db.select().from(shops).limit(1);
  return row ?? null;
}

/** For talking to the shop only. */
export async function shopKeys(s: Shop): Promise<ShopKeys> {
  const c = await getConnection("shop");
  if (!c || c.id !== s.connectionId) throw new ShopError(m("The keys for this shop are missing. Connect it again."));
  const storefront = typeof c.config.storefront === "string" && c.config.storefront ? c.config.storefront : undefined;
  return { url: s.url, key: String(c.config.consumerKey ?? c.config.clientId ?? c.config.collection ?? ""), secret: secretOf(c), ...(storefront ? { storefront } : {}) };
}

/** The secret WooCommerce signs its webhooks with. Made from this app's own secret, so it is never stored and survives reconnecting. */
const madeSecret = (url: string) => createHmac("sha256", getEnv().APP_SECRET).update(`shop-webhook:${url}`).digest("base64url");
/** The secret this shop's webhooks are signed with, or null when it sends none. */
export async function shopWebhookSecret(): Promise<string | null> {
  const s = await getShop();
  const hooks = s ? shopConnector(s.kind).webhooks : undefined;
  if (!s || !hooks) return null;
  return hooks.secret(await shopKeys(s).catch(() => ({ url: s.url, key: "", secret: "" })), madeSecret(s.url)) || null;
}

export type ConnectInput = { platform?: string; url: string; key?: string; secret: string; storefront?: string };

/** Checks the keys against the shop, saves them, and starts the first copy. */
export async function connectShop(input: ConnectInput): Promise<{ ok: true } | { ok: false; error: string }> {
  const platform: ShopPlatform = isPlatform(input.platform) ? input.platform : "woocommerce";
  const connector = shopConnector(platform);
  const n = connector.normalizeUrl(input.url);
  if (!n.ok) return n;
  const key = String(input.key ?? "").trim();
  const secret = String(input.secret ?? "").trim();
  if (platform === "woocommerce" && (!key || !secret)) return { ok: false, error: m("Enter the consumer key and the consumer secret.") };
  if (platform === "shopify" && (!key || !secret)) return { ok: false, error: m("Enter the app's client ID and client secret.") };
  if (!secret) return { ok: false, error: platform === "vendure" || platform === "payload" ? m("Enter the API key.") : m("Enter the secret API key.") };
  let storefront: string | undefined;
  if (input.storefront?.trim()) {
    const s = webAddress(input.storefront, "https://shop.example.com");
    if (!s.ok) return { ok: false, error: `The shop's own website: ${s.error}` };
    storefront = `${s.url.origin}${s.url.pathname.replace(/\/+$/, "")}`;
  }
  const keys: ShopKeys = { url: n.url, key, secret, ...(storefront ? { storefront } : {}) };
  let currency: string;
  try {
    currency = (await connector.check(keys)).currency;
  } catch (e) {
    return { ok: false, error: e instanceof ShopError ? e.message : m("Could not reach the shop. Check the address.") };
  }
  const webhooks = connector.webhooks ? await connector.webhooks.register(keys, await webhookUrl(), connector.webhooks.secret(keys, madeSecret(n.url))) : false;
  await db.transaction(async (tx) => {
    const [connected] = await tx.select().from(shops).limit(1);
    // After a disconnect the shops row is gone, but what was copied stays: compare with the shop it came from.
    const [left] = connected ? [] : await tx.select().from(settings).where(eq(settings.key, LAST_SHOP));
    const before = connected ?? (left ? (left.value as Partial<Shop>) : undefined);
    await tx.delete(shops);
    await tx.delete(settings).where(eq(settings.key, LAST_SHOP));
    const same = before?.url === n.url && before.kind === platform;
    if (before && !same) {
      // Another shop: its order and product numbers mean something else, so what the old shop gave us goes.
      await tx.delete(orders);
      await tx.delete(products);
      // What customers wrote stays, but belongs to no product of this shop.
      await tx.update(reviews).set({ product: sql`'gone:' || ${reviews.id}` });
    }
    const config = { url: n.url, ...(platform === "woocommerce" ? { consumerKey: key } : platform === "shopify" ? { clientId: key } : platform === "payload" && key ? { collection: key } : {}), ...(storefront ? { storefront } : {}) };
    const connection = await saveConnection({ kind: "shop", connector: platform, config, secret }, tx);
    // The same shop with new keys carries on where the copy was.
    await tx.insert(shops).values({
      kind: platform,
      url: n.url,
      connectionId: connection.id,
      currency,
      webhooks,
      ...(same
        ? { productsCursor: before.productsCursor ?? null, ordersCursor: before.ordersCursor ?? null, productsPage: before.productsPage ?? 1, ordersPage: before.ordersPage ?? 1, lastSyncAt: before.lastSyncAt ? new Date(before.lastSyncAt) : null }
        : {}),
    });
  });
  await enqueue(JOBS.shopSync, {}).catch(() => {});
  return { ok: true };
}

const LAST_SHOP = "shop_disconnected";
/** Forgets the keys. Orders and products already copied stay, and so does which shop they came from. */
export async function disconnectShop(): Promise<void> {
  await db.transaction(async (tx) => {
    const [s] = await tx.select().from(shops).limit(1);
    if (s) {
      const value = { kind: s.kind, url: s.url, productsCursor: s.productsCursor, ordersCursor: s.ordersCursor, productsPage: s.productsPage, ordersPage: s.ordersPage, lastSyncAt: s.lastSyncAt?.toISOString() ?? null };
      await tx.insert(settings).values({ key: LAST_SHOP, value }).onConflictDoUpdate({ target: settings.key, set: { value } });
    }
    await tx.delete(shops);
    await removeConnection("shop", tx);
  });
}
