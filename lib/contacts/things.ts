// What people do that a filter can count, and what can be asked about each. Safe to import in browser code (no database imports).
import { m } from "@/lib/i18n/translate";

export const PROPERTY_OPS = ["is", "is_not", "contains", "at_least", "at_most"] as const;
export type PropertyOp = (typeof PROPERTY_OPS)[number];

const SITE = ["url", "title"];
const SHOWN = [...SITE, "product", "price"];
/** `label` reads in a sentence, `pick` in a list. `properties` are all it has; the owner's own events have whatever was sent. */
export const THINGS = {
  order: { label: m("placed an order"), pick: m("Placed an order"), properties: ["total", "product", "country", "city"] },
  review: { label: m("wrote a review"), pick: m("Wrote a review"), properties: ["rating", "product"] },
  wishlist: { label: m("put something on their wish list"), pick: m("Put something on their wish list"), properties: ["product"] },
  email_sent: { label: m("got an email"), pick: m("Got an email"), properties: ["campaign"] },
  email_open: { label: m("opened an email"), pick: m("Opened an email"), properties: ["campaign"] },
  email_click: { label: m("clicked in an email"), pick: m("Clicked in an email"), properties: ["campaign", "link"] },
  page_view: { label: m("viewed a page"), pick: m("Viewed a page"), properties: SITE },
  product_view: { label: m("viewed a product"), pick: m("Viewed a product"), properties: SHOWN },
  add_to_cart: { label: m("put a product in the cart"), pick: m("Put a product in the cart"), properties: SHOWN },
  remove_from_cart: { label: m("took a product out of the cart"), pick: m("Took a product out of the cart"), properties: SHOWN },
  checkout: { label: m("started checkout"), pick: m("Started checkout"), properties: SITE },
  form_submit: { label: m("sent a form"), pick: m("Sent a form"), properties: SITE },
  custom: { label: m("did an event of your own"), pick: m("Your own event"), properties: null },
} as const satisfies Record<string, { label: string; pick: string; properties: readonly string[] | null }>;
export type Thing = keyof typeof THINGS;
export const THING_KEYS = Object.keys(THINGS) as [Thing, ...Thing[]];
/** Things only a connected shop reports. */
export const SHOP_THINGS: readonly Thing[] = ["order", "review", "wishlist", "product_view", "add_to_cart", "remove_from_cart", "checkout"];

export const PROPERTY_LABEL: Record<string, string> = {
  total: m("total"),
  product: m("product"),
  country: m("country"),
  city: m("city"),
  campaign: m("campaign"),
  link: m("link"),
  url: m("page address"),
  title: m("page title"),
  price: m("price"),
  rating: m("stars"),
};
/** These hold numbers; the others hold text. */
export const NUMBERS = ["total", "price", "rating"];
/** Kept for 180 days only (lib/site/events.ts, lib/events/custom.ts), so "ever" is at most that. */
export const KEPT_DAYS = 180;
export const isShortLived = (what: Thing) => !["order", "review", "wishlist", "email_sent", "email_open", "email_click"].includes(what);
