import { Code, Columns2, Heading, Image as ImageIcon, Minus, MoveVertical, RectangleHorizontal, Share2, ShoppingBag, Type } from "lucide-react";
import type { Block } from "@/lib/email/blocks";

export const newId = () => Math.random().toString(36).slice(2, 10);

export const blank: Record<Block["type"], () => Block> = {
  heading: () => ({ id: newId(), type: "heading", text: "", align: "left" }),
  text: () => ({ id: newId(), type: "text", text: "" }),
  image: () => ({ id: newId(), type: "image", src: "", alt: "" }),
  button: () => ({ id: newId(), type: "button", label: "Shop now", href: "" }),
  columns: () => ({ id: newId(), type: "columns", columns: [[], []] }),
  product: () => ({ id: newId(), type: "product", name: "", price: "", href: "", label: "Shop now" }),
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
  social: ["Social links", Share2],
  divider: ["Divider", Minus],
  spacer: ["Space", MoveVertical],
  html: ["HTML", Code],
};

export const isUrl = (u: string | undefined) => !!u && /^https?:\/\/\S+$/i.test(u);
/** What a block still needs before it can be saved, or null. */
export function missing(b: Block): string | null {
  switch (b.type) {
    case "image":
      return !isUrl(b.src) ? "Choose a picture." : b.href && !isUrl(b.href) ? "The link must start with https://." : null;
    case "button":
      return !b.label.trim() ? "Give the button a label." : !isUrl(b.href) ? "Give the button a link that starts with https://." : null;
    case "product":
      return !b.name.trim() ? "Choose a product." : !isUrl(b.href) ? "Give the product a link that starts with https://." : b.image && !isUrl(b.image) ? "The picture's address must start with https://." : null;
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
