import { z } from "zod";
import { readSetting, writeSetting } from "@/lib/channels/settings";
import { m } from "@/lib/i18n/translate";
import { getShop } from "@/lib/shop/connection";
import { shopConnector } from "@/lib/shop/connectors";
import type { ReviewSettings } from "./types";

const KEY = "reviews";
const schema = z.object({
  publish: z.enum(["wait", "now"]),
  thanks: z
    .object({ type: z.enum(["percent", "fixed"]), amount: z.number().positive().max(100_000), days: z.number().int().min(1).max(365) })
    .refine((c) => c.type !== "percent" || c.amount <= 100)
    .nullable(),
});

export async function getReviewSettings(): Promise<ReviewSettings> {
  const r = schema.safeParse(await readSetting(KEY));
  return r.success ? r.data : { publish: "wait", thanks: null };
}

export async function saveReviewSettings(input: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
  const r = schema.safeParse(input);
  if (!r.success) return { ok: false, error: m("That discount is not valid: an amount above zero, at most 100%, for 1 to 365 days.") };
  if (r.data.thanks) {
    const shop = await getShop();
    if (!shop || !shopConnector(shop.kind).createCoupon) return { ok: false, error: m("A thank-you code needs a connected WooCommerce or Shopify shop: the code is made there.") };
  }
  await writeSetting(KEY, r.data);
  return { ok: true };
}
