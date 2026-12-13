import { m, type T } from "@/lib/i18n/translate";

/** The personal field for a first name, with a stand-in word in the owner's language for when there is none. */
export const firstName = (t: T) => `{{first_name|${t("there")}}}`;

/** Personal fields the owner can put in: what each is called, and what stands in when there is none. */
const NAMES: Record<string, [string, string?]> = {
  first_name: [m("First name"), m("there")],
  last_name: [m("Last name")],
  email: [m("Email")],
  coupon: [m("Discount code")],
  coupon_expires: [m("When the discount code ends")],
  product: [m("Product it is about"), m("your pick")],
  product_url: [m("Link to that product")],
  order_number: [m("Order number")],
  order_total: [m("Order total")],
  order_date: [m("Order date")],
  order_refund: [m("Money given back")],
  tracking_number: [m("Tracking number")],
  tracking_url: [m("Tracking link")],
  carrier: [m("Delivery company")],
  review_url: [m("Link to review the order")],
  account_url: [m("Link to the customer page")],
  unsubscribe_url: [m("Unsubscribe link")],
};
/** Everything that can be put in, the owner's own fields after the name and address. */
export const fieldOptions = (t: T, own: string[]): [string, string][] => {
  const all = Object.entries(NAMES).map(([k, [name, other]]): [string, string] => [t(name), other ? `{{${k}|${t(other)}}}` : `{{${k}}}`]);
  return [...all.slice(0, 3), ...own.map((f): [string, string] => [f, `{{fields.${f}}}`]), ...all.slice(3)];
};

const PARTS = /^\{\{\s*([\w.-]+)\s*(?:\|([^{}]*))?\}\}$/;
/** A field in a text, and the same with other text around it. */
export const FIELD = /\{\{\s*[\w.-]+\s*(?:\|[^{}<>]*)?\}\}/g;
export const partsOf = (tag: string) => {
  const x = PARTS.exec(tag);
  return x ? { name: x[1], other: x[2]?.trim() ?? "" } : null;
};
/** What a field is called on the screen. */
export const fieldName = (t: T, tag: string): string => {
  const name = partsOf(tag)?.name;
  return !name ? tag : NAMES[name] ? t(NAMES[name][0]) : name.startsWith("fields.") ? name.slice(7) : name;
};
