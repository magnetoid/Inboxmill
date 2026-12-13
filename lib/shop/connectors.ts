import { medusa } from "./medusa";
import { payload } from "./payload";
import { shopify } from "./shopify";
import type { ShopConnector, ShopPlatform } from "./types";
import { vendure } from "./vendure";
import { woocommerce } from "./woo";

export const SHOP_CONNECTORS: Record<ShopPlatform, ShopConnector> = { woocommerce, shopify, vendure, medusa, payload };
export const shopConnector = (platform: string | null | undefined): ShopConnector => SHOP_CONNECTORS[(platform ?? "woocommerce") as ShopPlatform] ?? woocommerce;
