import { isProductLink } from "@/lib/email/merge";
import { Code, Columns2, Heading, Image as ImageIcon, Minus, MoveVertical, RectangleHorizontal, Share2, ShoppingBag, Sparkles, Type } from "lucide-react";
import type { Block, ProductSource } from "@/lib/email/blocks";

export const newId = () => Math.random().toString(36).slice(2, 10);

export const blank: Record<Block["type"], () => Block> = {
  heading: () => ({ id: newId(), type: "heading", text: "", align: "left" }),
  text: () => ({ id: newId(), type: "text", text: "" }),
  image: () => ({ id: newId(), type: "image", src: "", alt: "" }),
  button: () => ({ id: newId(), type: "button", label: "Shop now", href: "" }),
  columns: () => ({ id: newId(), type: "columns", columns: [[], []] }),
  product: () => ({ id: newId(), type: "product", name: "", price: "", href: "", label: "Shop now" }),
  products: () => ({ id: newId(), type: "products", source: "for_you", max: 4, perRow: 2, label: "Shop now" }),
  social: () => ({ id: newId(), type: "social", links: [] }),
  divider: () => ({ id: newId(), type: "divider" }),
  spacer: () => ({ id: newId(), type: "spacer", size: "m" }),
  html: () => ({ id: newId(), type: "html", html: "" }),
};
export const blockMeta: Record<Block["type"], [string, typeof Type]> = {
  heading: ["Heading", Heading],
  text: ["Text", Type],
  image: ["Image", ImageIcon],
  button: ["Button", RectangleHorizontal],
  columns: ["Columns", Columns2],
  product: ["Product", ShoppingBag],
  products: ["Products for each person", Sparkles],
  social: ["Social links", Share2],
  divider: ["Divider", Minus],
  spacer: ["Space", MoveVertical],
  html: ["HTML", Code],
};

/** What a "products" block can show: its name, and what to know about it. */
export const SOURCES: Record<ProductSource, [string, string]> = {
  for_you: ["Picks for them", "What people with the same taste bought, then best sellers. Leaves out what they already have."],
  cart: ["Their cart", "What they put in the cart in the last 7 days and did not buy. Needs the site script."],
  subject: ["The flow's product", "For back-in-stock and price-drop flows: the product it is about."],
  viewed: ["What they looked at", "From the last 30 days, newest first. Needs the site script."],
  best_sellers: ["Best sellers", "Most sold in the last 90 days, without what they already have."],
  newest: ["New products", "The newest in your shop, without what they already have."],
};

export const isUrl = (u: string | undefined) => !!u && /^https?:\/\/\S+$/i.test(u);
const isLink = (u: string | undefined) => isUrl(u) || (!!u && isProductLink(u));
/** What a block still needs before it can be saved, or null. */
export function missing(b: Block): string | null {
  switch (b.type) {
    case "image":
      return !isUrl(b.src) ? "Choose a picture." : b.href && !isLink(b.href) ? "The link must start with https://." : null;
    case "button":
      return !b.label.trim() ? "Give the button a label." : !isLink(b.href) ? "Give the button a link that starts with https://." : null;
    case "product":
      return !b.name.trim() ? "Choose a product." : !isLink(b.href) ? "Give the product a link that starts with https://." : b.image && !isUrl(b.image) ? "The picture's address must start with https://." : null;
    case "social":
      return b.links.every((l) => isUrl(l.url)) ? null : "Give every network a link that starts with https://.";
    case "columns":
      return b.columns.flat().map(missing).find(Boolean) ?? null;
    default:
      return null;
  }
}

/** Puts a tag where the cursor was in a text box. */
export function putIn(el: HTMLInputElement, text: string, tag: string): string {
  const at = Math.min(el.selectionStart ?? text.length, text.length);
  return text.slice(0, at) + tag + text.slice(Math.min(el.selectionEnd ?? at, text.length));
}
