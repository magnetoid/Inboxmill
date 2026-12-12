import { orderField, SAMPLE_ORDER, type OrderShown } from "./order";

export type MergeContact = { email: string; firstName?: string | null; lastName?: string | null; fields: Record<string, string>; coupon?: string | null; /** What {{product}} and {{product_url}} say: the product a flow is about, or the first one in the cart. */ product?: { name: string; url: string } | null; /** The order a flow is about, or the last one. */ order?: OrderShown | null };

const TAG = /\{\{\s*([\w.-]+)\s*(?:\|([^}]*))?\}\}/g;

export const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

function lookup(name: string, c: MergeContact): string | null | undefined {
  if (name === "first_name") return c.firstName;
  if (name === "last_name") return c.lastName;
  if (name === "email") return c.email;
  if (name === "coupon") return c.coupon;
  if (name === "product") return c.product?.name;
  if (name === "product_url") return c.product?.url;
  if (name.startsWith("fields.")) return c.fields[name.slice(7)];
  return orderField(name, c.order);
}

/** Fills {{first_name|fallback}}-style tags. Missing values use the fallback or become empty. */
export function applyMerge(template: string, contact: MergeContact, escape: "html" | "none"): string {
  return template.replace(TAG, (_, name: string, fallback?: string) => {
    const v = lookup(name, contact);
    const out = v != null && String(v).trim() !== "" ? String(v) : (fallback?.trim() ?? "");
    return escape === "html" ? escapeHtml(out) : out;
  });
}

const OWN_TAGS = new Set(["unsubscribe_url", "coupon", "product", "product_url"]);
/** Whether a text shows the product it is about. */
export const usesProduct = (...texts: string[]) => texts.some((t) => /\{\{\s*product(_url)?\s*(\|[^}]*)?\}\}/.test(t));
/** {{product_url}} or {{tracking_url}} as a whole link address, with or without a web address to use when there is none. */
export const isPersonalLink = (href: string) => /^\{\{\s*(?:product|tracking)_url\s*(\|\s*https?:\/\/[^\s{}"'<>]+\s*)?\}\}$/i.test(href.trim());
/** Puts the product's address in place of {{product_url}}, or the one after the bar, before links are tracked. */
export const fillProductLink = (html: string, url: string | null | undefined) => html.replace(/\{\{\s*product_url\s*(?:\|([^}]*))?\}\}/g, (_, other?: string) => (url ? escapeHtml(url) : (other ?? "").trim()));
export const SAMPLE_PRODUCT = { name: "Sample product", url: "https://example.com/sample-product" };
/** What {{coupon}} shows before the real code is made. */
export const SAMPLE_COUPON = "SAMPLE-CODE";

/**
 * The personal fields a subject and body use, and which of them sit inside a link address.
 * Each recipient gets their own value there, so a preview cannot show what everyone will see.
 */
export function personalFields(subject: string, html: string): { used: string[]; inLinks: string[] } {
  const names = (text: string) => [...text.matchAll(TAG)].map((m) => m[1]).filter((n) => !OWN_TAGS.has(n));
  const inLinks = [...html.matchAll(/\b(?:href|src)\s*=\s*("[^"]*"|'[^']*')/gi)].flatMap((m) => names(m[1]));
  const uniq = (a: string[]) => [...new Set(a)].sort();
  return { used: uniq([...names(subject), ...names(html)]), inLinks: uniq(inLinks) };
}

/** An email as the sample person, Alex, would get it. */
export const sampleHtml = (html: string): string =>
  applyMerge(html.replace(/\{\{\s*unsubscribe_url\s*\}\}/g, "#"), { email: "alex@example.com", firstName: "Alex", lastName: "Sample", fields: {}, coupon: SAMPLE_COUPON, product: SAMPLE_PRODUCT, order: SAMPLE_ORDER }, "html");
