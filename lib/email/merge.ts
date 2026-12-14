import { formatFor } from "@/lib/format";
import type { Locale } from "@/lib/i18n/locales";
import { orderField, SAMPLE_ORDER, type OrderShown } from "./order";

export type MergeContact = { email: string; firstName?: string | null; lastName?: string | null; fields: Record<string, string>; coupon?: string | null; /** When that code ends, as the customer reads it. Empty when it has no end. */ couponExpires?: string | null; /** What {{product}} and {{product_url}} say: the product a flow is about, or the first one in the cart. */ product?: { name: string; url: string } | null; /** The order a flow is about, or the last one. */ order?: OrderShown | null; /** Their own link to the customer page. Empty while that page is off. */ account?: string | null };

const TAG = /\{\{\s*([\w.-]+)\s*(?:\|([^}]*))?\}\}/g;

export const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

function lookup(name: string, c: MergeContact): string | null | undefined {
  if (name === "first_name") return c.firstName;
  if (name === "last_name") return c.lastName;
  if (name === "email") return c.email;
  if (name === "coupon") return c.coupon;
  if (name === "coupon_expires") return c.couponExpires;
  if (name === "product") return c.product?.name;
  if (name === "product_url") return c.product?.url;
  if (name === "account_url") return c.account;
  if (name.startsWith("fields.")) return c.fields[name.slice(7)];
  return orderField(name, c.order);
}

/** A coupon block's "Valid until" line goes when the code has no end. */
const withoutEnd = (html: string, c: MergeContact) => (c.couponExpires ? html : html.replace(/<p\b[^>]*\bdata-ends="[^"]*"[^>]*>[\s\S]*?<\/p>/g, ""));
/** The end of a discount code, for {{coupon_expires}}. */
export const couponEnds = (at: Date, locale: Locale, zone: string) => formatFor(locale).dateWith(at, { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", timeZone: zone });

/** Fills {{first_name|fallback}}-style tags. Missing values use the fallback or become empty. */
export function applyMerge(template: string, contact: MergeContact, escape: "html" | "none"): string {
  return (escape === "html" ? withoutEnd(template, contact) : template).replace(TAG, (_, name: string, fallback?: string) => {
    const v = lookup(name, contact);
    const out = v != null && String(v).trim() !== "" ? String(v) : (fallback?.trim() ?? "");
    return escape === "html" ? escapeHtml(out) : out;
  });
}

const OWN_TAGS = new Set(["unsubscribe_url", "coupon", "coupon_expires", "product", "product_url", "review_url", "account_url"]);
/** Whether a text shows the product it is about. */
export const usesProduct = (...texts: string[]) => texts.some((t) => /\{\{\s*product(_url)?\s*(\|[^}]*)?\}\}/.test(t));
/** Whether a text links to the customer page. */
export const usesAccount = (...texts: string[]) => texts.some((t) => /\{\{\s*account_url\s*(\|[^}]*)?\}\}/.test(t));
/** {{product_url}}, {{tracking_url}}, {{review_url}} or {{account_url}} as a whole link address, with or without a web address to use when there is none. */
export const isPersonalLink = (href: string) => /^\{\{\s*(?:product|tracking|review|account)_url\s*(\|\s*https?:\/\/[^\s{}"'<>]+\s*)?\}\}$/i.test(href.trim());
/** Puts the product's address in place of {{product_url}}, or the one after the bar, before links are tracked. */
export const fillProductLink = (html: string, url: string | null | undefined) => html.replace(/\{\{\s*product_url\s*(?:\|([^}]*))?\}\}/g, (_, other?: string) => (url ? escapeHtml(url) : (other ?? "").trim()));
export const SAMPLE_PRODUCT = { name: "Sample product", url: "https://example.com/sample-product" };
export const SAMPLE_ACCOUNT = "https://example.com/account";
/** What {{coupon}} shows before the real code is made. */
export const SAMPLE_COUPON = "SAMPLE-CODE";

/**
 * The personal fields a subject and body use, and which of them sit inside a link address.
 * Each recipient gets their own value there, so a preview cannot show what everyone will see.
 */
export function personalFields(subject: string, html: string): { used: string[]; inLinks: string[] } {
  const names = (text: string) => [...text.matchAll(TAG)].map((m) => m[1]).filter((n) => !OWN_TAGS.has(n) && !n.startsWith("survey."));
  const inLinks = [...html.matchAll(/\b(?:href|src)\s*=\s*("[^"]*"|'[^']*')/gi)].flatMap((m) => names(m[1]));
  const uniq = (a: string[]) => [...new Set(a)].sort();
  return { used: uniq([...names(subject), ...names(html)]), inLinks: uniq(inLinks) };
}

/** When the sample code ends: a week from now. */
export const sampleEnds = (locale: Locale = "en", zone = "UTC") => couponEnds(new Date(Date.now() + 7 * 86_400_000), locale, zone);

/** An email as the sample person, Alex, would get it. */
export const sampleHtml = (html: string, couponExpires: string | null = sampleEnds()): string =>
  applyMerge(html.replace(/\{\{survey\.[\w.-]+\}\}/g, "#").replace(/\{\{\s*unsubscribe_url\s*\}\}/g, "#"), { email: "alex@example.com", firstName: "Alex", lastName: "Sample", fields: {}, coupon: SAMPLE_COUPON, couponExpires, product: SAMPLE_PRODUCT, order: SAMPLE_ORDER, account: SAMPLE_ACCOUNT }, "html");
