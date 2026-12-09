import { medusa } from "./medusa";
import { shopify } from "./shopify";
import type { ShopConnector, ShopPlatform } from "./types";
import { vendure } from "./vendure";
import { woocommerce } from "./woo";

export const SHOP_CONNECTORS: Record<ShopPlatform, ShopConnector> = { woocommerce, shopify, vendure, medusa };
export const shopConnector = (platform: string | null | undefined): ShopConnector => SHOP_CONNECTORS[(platform ?? "woocommerce") as ShopPlatform] ?? woocommerce;
