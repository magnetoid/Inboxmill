// A discount code for one campaign or flow email: made in the shop once, when the owner starts the sending,
// and shown to every recipient by {{coupon}}. One code for everyone, used once per customer.
import type { Format } from "@/lib/format";
import { m, makeT, type T } from "@/lib/i18n/translate";
import { randomInt } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, type CouponSettings } from "@/db/schema";
import { getShop, shopKeys } from "@/lib/shop/connection";
import { shopConnector } from "@/lib/shop/connectors";
import { ShopError } from "@/lib/shop/types";
import { blocksOfB, campaignHtml, getCampaign, type Campaign } from "./service";

/** Holds {{coupon}}, which is not a message format: lib/campaigns/messages.ts shows it translated. */
export const NO_COUPON = "This email shows {{coupon}}, but has no discount code. Add one under Setup, or take {{coupon}} out.";
export const NO_SHOP = m("Connect a WooCommerce or Shopify shop first: the discount code is made in your shop.");
export const NO_COUPONS_THERE = m("Discount codes work with WooCommerce and Shopify shops for now.");
const TAG = /\{\{\s*coupon\s*(\|[^}]*)?\}\}/;
const LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** Whether the email's words use {{coupon}}. */
export async function usesCoupon(c: Campaign): Promise<boolean> {
  if (c.channel === "sms" || c.channel === "whatsapp") return TAG.test(c.text);
  const other = blocksOfB(c);
  return [c.subject, c.previewText ?? "", c.abTest?.subjectB ?? "", c.abTest?.previewTextB ?? "", await campaignHtml(c), other ? await campaignHtml({ ...c, blocks: other }) : ""].some((t) => TAG.test(t));
}

/** A code people can type: four letters from the campaign's name, then six random ones. */
export function makeCode(name: string): string {
  const head = name.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4);
  const pick = (n: number) => Array.from({ length: n }, () => LETTERS[randomInt(LETTERS.length)]).join("");
  return `${head}${pick(4 - head.length)}-${pick(6)}`;
}

const EN = makeT("en", {});
/** English unless a `t` is given. With `f` the amount follows the reader's language. */
export const describeCoupon = (c: CouponSettings, flow = false, t: T = EN, f?: Format) => {
  const amount =
    c.type === "percent"
      ? f ? f.number(c.amount / 100, { style: "percent", maximumFractionDigits: 2 }) : `${c.amount}%`
      : f ? f.number(c.amount, { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false }) : c.amount.toFixed(2);
  return flow ? t("{amount} off", { amount }) : t("{amount} off, valid {days, plural, one {# day} other {# days}}", { amount, days: c.days });
};

/**
 * Makes the email's discount code in the shop, unless it has one already. Called only for the owner's own yes:
 * starting or approving a campaign, or turning a flow on. Refuses an email that shows {{coupon}} without a code.
 */
export async function ensureCoupon(id: string, from: Date = new Date()): Promise<{ ok: true; code: string | null } | { ok: false; error: string }> {
  const c = await getCampaign(id);
  if (!c) return { ok: true, code: null };
  if (c.couponCode) return { ok: true, code: c.couponCode };
  if (!c.coupon) return (await usesCoupon(c)) ? { ok: false, error: NO_COUPON } : { ok: true, code: null };
  const shop = await getShop();
  if (!shop) return { ok: false, error: NO_SHOP };
  const connector = shopConnector(shop.kind);
  if (!connector.createCoupon) return { ok: false, error: NO_COUPONS_THERE };
  const code = makeCode(c.name);
  try {
    await connector.createCoupon(await shopKeys(shop), {
      code,
      type: c.coupon.type,
      amount: c.coupon.amount,
      // A flow writes to people for months with the same code, so its code has no end: each person may still use it once.
      expiresAt: c.flowId ? null : new Date(from.getTime() + c.coupon.days * 86_400_000),
      title: `Inboxmill: ${c.name}`.slice(0, 200),
    });
  } catch (e) {
    if (e instanceof ShopError) return { ok: false, error: e.message };
    throw e;
  }
  // Two starts at once may each make a code: the first one saved is the one everyone gets.
  const [saved] = await db.update(campaigns).set({ couponCode: code, couponMadeAt: new Date() }).where(and(eq(campaigns.id, id), isNull(campaigns.couponCode))).returning({ code: campaigns.couponCode });
  if (saved) return { ok: true, code };
  const [now] = await db.select({ code: campaigns.couponCode }).from(campaigns).where(eq(campaigns.id, id));
  return { ok: true, code: now?.code ?? code };
}
