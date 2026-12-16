import { isPersonalLink } from "@/lib/email/merge";
import { ClipboardList, Code, Columns2, Heading, ListChecks, Image as ImageIcon, MessageSquareQuote, Minus, MoveVertical, RectangleHorizontal, Share2, Newspaper, ReceiptText, ShoppingBag, Sparkles, Star, TicketPercent, Timer, Type } from "lucide-react";
import type { Block, Leaf, ProductSource } from "@/lib/email/blocks";
import type { Template } from "@/lib/email/designs";
import { m, type T } from "@/lib/i18n/translate";

export const newId = () => Math.random().toString(36).slice(2, 10);

/** New blocks. What they put in the email is the owner's own text from then on, so it is written in the owner's language. */
export const blank: Record<Block["type"], (t: T) => Block> = {
  heading: () => ({ id: newId(), type: "heading", text: "", align: "left" }),
  text: () => ({ id: newId(), type: "text", text: "" }),
  image: () => ({ id: newId(), type: "image", src: "", alt: "" }),
  button: (t) => ({ id: newId(), type: "button", label: t("Read more"), href: "" }),
  columns: () => ({ id: newId(), type: "columns", columns: [[], []] }),
  product: (t) => ({ id: newId(), type: "product", name: "", price: "", href: "", label: t("Shop now") }),
  products: (t) => ({ id: newId(), type: "products", source: "for_you", max: 4, perRow: 2, label: t("Shop now") }),
  order: () => ({ id: newId(), type: "order", pictures: true }),
  coupon: (t) => ({ id: newId(), type: "coupon", text: t("Your discount code") }),
  // In three days, at a whole hour.
  countdown: () => ({ id: newId(), type: "countdown", ends: "date", at: new Date(Math.ceil(Date.now() / 3600_000) * 3600_000 + 3 * 86_400_000).toISOString(), hours: 48 }),
  ask_review: () => ({ id: newId(), type: "ask_review", pictures: true }),
  reviews: () => ({ id: newId(), type: "reviews", reviews: [], pictures: true }),
  survey: (t) => ({ id: newId(), type: "survey", question: t("How likely are you to recommend us to a friend?"), kind: "nps", options: [], field: "recommend" }),
  form: () => ({ id: newId(), type: "form", form: "" }),
  posts: (t) => ({ id: newId(), type: "posts", feed: "", max: 3, pictures: true, label: t("Read more") }),
  social: () => ({ id: newId(), type: "social", links: [] }),
  divider: () => ({ id: newId(), type: "divider" }),
  spacer: () => ({ id: newId(), type: "spacer", size: "m" }),
  html: () => ({ id: newId(), type: "html", html: "" }),
};
export const blockMeta: Record<Block["type"], [string, typeof Type]> = {
  heading: [m("Heading"), Heading],
  text: [m("Text"), Type],
  image: [m("Image"), ImageIcon],
  button: [m("Button"), RectangleHorizontal],
  columns: [m("Columns"), Columns2],
  product: [m("Product"), ShoppingBag],
  products: [m("Products for each person"), Sparkles],
  order: [m("Their order"), ReceiptText],
  coupon: [m("Discount code"), TicketPercent],
  countdown: [m("Countdown"), Timer],
  ask_review: [m("Ask for a review"), Star],
  reviews: [m("Reviews"), MessageSquareQuote],
  survey: [m("Question"), ListChecks],
  form: [m("Signup form"), ClipboardList],
  posts: [m("Blog posts"), Newspaper],
  social: [m("Social links"), Share2],
  divider: [m("Divider"), Minus],
  spacer: [m("Space"), MoveVertical],
  html: ["HTML", Code],
};

/** What a "products" block can show: its name, and what to know about it. */
export const SOURCES: Record<ProductSource, [string, string]> = {
  for_you: [m("Picks for them"), m("What people with the same taste bought, then best sellers. Leaves out what they already have.")],
  cart: [m("Their cart"), m("What they put in the cart in the last 7 days and did not buy. Needs the site script.")],
  subject: [m("The flow's product"), m("For flows about one product, such as back in stock, price drop or wish list.")],
  viewed: [m("What they looked at"), m("From the last 30 days, newest first. Needs the site script.")],
  wishlist: [m("Their wish list"), m("What they put on their wish list and can still buy, newest first. Needs the wish list button on your shop.")],
  best_sellers: [m("Best sellers"), m("Most sold in the last 90 days, without what they already have.")],
  newest: [m("New products"), m("The newest in your shop, without what they already have.")],
};

export const isUrl = (u: string | undefined) => !!u && /^https?:\/\/\S+$/i.test(u);
const isLink = (u: string | undefined) => isUrl(u) || (!!u && isPersonalLink(u));
/** What a block still needs before it can be saved, or null. Show it with t(). */
export function missing(b: Block): string | null {
  switch (b.type) {
    case "image":
      return !isUrl(b.src) ? m("Choose a picture.") : b.href && !isLink(b.href) ? m("The link must start with https://.") : null;
    case "button":
      return !b.label.trim() ? m("Give the button a label.") : !isLink(b.href) ? m("Give the button a link that starts with https://.") : null;
    case "product":
      return !b.name.trim() ? m("Choose a product.") : !isLink(b.href) ? m("Give the product a link that starts with https://.") : b.image && !isUrl(b.image) ? m("The picture's address must start with https://.") : null;
    case "social":
      return b.links.every((l) => isUrl(l.url)) ? null : m("Give every network a link that starts with https://.");
    case "reviews":
      return b.reviews.length ? null : m("Choose the reviews to show.");
    case "survey":
      return !b.question.trim() ? m("Write the question.") : b.kind === "choice" && b.options.length < 2 ? m("Each question needs at least two answers.") : b.kind === "choice" && b.options.some((o) => !o.trim()) ? m("Write every answer.") : null;
    case "form":
      return b.form ? null : m("Choose a form.");
    case "countdown":
      return b.ends === "date" && !b.at ? m("Choose when the countdown ends.") : null;
    case "posts":
      return isUrl(b.feed) ? null : m("Give the address of your blog, then press “Find the posts”.");
    case "products":
      return b.only?.min !== undefined && b.only.max !== undefined && b.only.min > b.only.max ? m("The highest price is below the lowest.") : null;
    case "columns":
      return b.columns.flat().map(missing).find(Boolean) ?? null;
    default:
      return null;
  }
}

/** What stops an email from being saved. An empty picture does not: it is left out until one is chosen. */
export function blocksSaving(b: Block): string | null {
  if (b.type === "columns") return b.columns.flat().map(blocksSaving).find(Boolean) ?? null;
  return missing(b.type === "image" && !b.src.trim() ? { ...b, src: "https://example.com" } : b);
}

/** Puts a tag where the cursor was in a text box. */
export function putIn(el: HTMLInputElement, text: string, tag: string): string {
  const at = Math.min(el.selectionStart ?? text.length, text.length);
  return text.slice(0, at) + tag + text.slice(Math.min(el.selectionEnd ?? at, text.length));
}

const NAME_TAG = "{{first_name|there}}";
/** Starter text, with the first-name field kept out of the sentence so the sentence can be translated. */
const say = (t: T, text: string) => (text.includes(NAME_TAG) ? t(text.split(NAME_TAG).join("{name}"), { name: `{{first_name|${t("there")}}}` }) : t(text));
const localLeaf = (t: T, b: Block): Block =>
  b.type === "heading" || b.type === "text" ? { ...b, text: say(t, b.text) } : b.type === "button" ? { ...b, label: say(t, b.label) } : b.type === "columns" ? { ...b, columns: b.columns.map((c) => c.map((x) => localLeaf(t, x) as Leaf)) } : b;
export const localBlocks = (t: T, blocks: Block[]): Block[] => blocks.map((b) => localLeaf(t, b));
/** A starter layout in the owner's language: once used, its words are the owner's own. The owner's own templates stay as they are. */
export const localStarter = (t: T, tpl: Template): Template => (tpl.id.startsWith("starter:") ? { ...tpl, name: t(tpl.name), blocks: localBlocks(t, tpl.blocks) } : tpl);
