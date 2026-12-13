// Blocks that differ from person to person: products chosen for them, and blocks shown only to some people.
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { contacts } from "@/db/schema";
import { filterToSql } from "@/lib/contacts/filter";
import { describeFilter, type Filter } from "@/lib/contacts/filter-types";
import type { ProductFinder, Shown, Who } from "@/lib/shop/personal";
import { orderLink, SAMPLE_ORDER, type OrderShown, type ToReview } from "./order";
import { isHttpUrl, OWN_SOURCES, type Block, type Leaf, type ProductSource } from "./blocks";
import { everyBlock } from "./tree";
import { getHubSettings } from "@/lib/hub/settings";
import { m, makeT, type T } from "@/lib/i18n/translate";

type Products = Extract<Leaf, { type: "products" }>;


/** A button that only leads to the customer page: it goes while that page is off. */
const toAccount = (href: string) => /^\{\{\s*account_url\s*\}\}$/.test(href.trim());
/** Whether this email differs between people in more than its words. */
export const isPersonal = (blocks: Block[]) => everyBlock(blocks).some((b) => b.type === "products" || b.type === "order" || b.type === "ask_review" || (b.type === "countdown" && b.ends !== "date") || (b.type === "button" && (orderLink(b.href) || toAccount(b.href))) || b.showTo);

export const SOURCE_WORDS: Record<ProductSource, string> = {
  cart: m("what they left in their cart"),
  subject: m("the product the flow is about"),
  for_you: m("picks for them, from what they bought and looked at"),
  viewed: m("what they looked at lately"),
  wishlist: m("what is on their wish list"),
  best_sellers: m("best sellers they do not have yet"),
  newest: m("new products they do not have yet"),
};
const ENGLISH = makeT("en", {});
/** What a products block leaves out, in words. Only the category is a name; prices are in the shop's currency. */
function describeOnly(b: Products, t: T): string[] {
  const o = b.only;
  if (!o || OWN_SOURCES.includes(b.source)) return [];
  return [
    ...(o.category ? [t("Only products from “{category}”.", { category: o.category })] : []),
    ...(o.min !== undefined ? [t("Only products from {price} up.", { price: o.min })] : []),
    ...(o.max !== undefined ? [t("Only products up to {price}.", { price: o.max })] : []),
    ...(o.sale ? [t("Only products whose price went down.")] : []),
  ];
}
/** An order block with the order in it. Only lib/email/render.tsx reads it; it is never stored. */
export type FilledOrder = Extract<Leaf, { type: "order" }> & { order?: OrderShown };
/** An ask_review block with what to ask about, the same way. */
export type FilledAsk = Extract<Leaf, { type: "ask_review" }> & { items?: ToReview[] };
/** What the preview cannot show, in words, for whoever approves the email. In English unless given the reader's `t`. */
export function describePersonal(blocks: Block[], t: T = ENGLISH): string[] {
  return everyBlock(blocks).flatMap((b) => [
    ...(b.type === "products" ? [t("Up to {n, plural, one {# product} other {# products}}, different for each person: {source}.", { n: b.max, source: t(SOURCE_WORDS[b.source]) }), ...describeOnly(b, t)] : []),
    ...(b.type === "order" ? [t("The items and the total of each person's own order.")] : []),
    ...(b.type === "ask_review" ? [t("The products of each person's own order that they have not reviewed yet.")] : []),
    ...(b.type === "countdown" && b.ends === "hours" ? [t("A countdown of {n, plural, one {# hour} other {# hours}}, from the moment each person's email goes out.", { n: b.hours })] : []),
    ...(b.type === "countdown" && b.ends === "coupon" ? [t("A countdown to the end of each person's own discount code.")] : []),
    ...(b.showTo ? [t("One {type} block goes only to “{name}”. {filter}.", { type: b.type, name: b.showTo.name, filter: describeFilter(b.showTo.filter, t) })] : []),
  ]);
}

function asProduct(p: Shown, b: Products, i: number): Leaf {
  return { id: `${b.id}-${i}`, type: "product", name: p.name, price: p.price, image: p.image && isHttpUrl(p.image) ? p.image : undefined, href: p.url, label: b.label, style: b.style };
}
/** Products as blocks, in rows of two or three when asked for and when there is room. */
function layOut(list: Shown[], b: Products, inColumn: boolean): Block[] {
  const items = list.filter((p) => isHttpUrl(p.url)).map((p, i) => asProduct(p, b, i));
  const n = inColumn ? 1 : Math.min(b.perRow, items.length);
  if (n < 2) return items;
  const rows: Block[] = [];
  for (let i = 0; i < items.length; i += n) rows.push({ id: `${b.id}-r${i}`, type: "columns", columns: Array.from({ length: n }, (_, c) => (items[i + c] ? [items[i + c]] : [])) });
  return rows;
}

/** What countdowns count to: from `now` on, or until the person's own code ends. */
export type Times = { now?: Date; codeEnds?: Date | null };

async function build(blocks: Block[], shown: (b: Block) => Promise<boolean>, products: (b: Products) => Promise<Shown[]>, order: () => Promise<OrderShown | null>, times: Times, account: () => Promise<boolean> = async () => true): Promise<Block[]> {
  const list = async (from: Block[], inColumn: boolean): Promise<Block[]> => {
    const out: Block[] = [];
    for (const b of from) {
      if (b.showTo && !(await shown(b))) continue;
      const { showTo: _, ...rest } = b;
      const plain = rest as Block;
      if (plain.type === "products") out.push(...layOut(await products(plain), plain, inColumn));
      else if (plain.type === "order") {
        const o = await order();
        if (o) out.push({ ...plain, order: o } as FilledOrder);
      } else if (plain.type === "countdown") {
        const at = plain.ends === "hours" ? new Date((times.now ?? new Date()).getTime() + plain.hours * 3600_000) : plain.ends === "coupon" ? times.codeEnds : null;
        if (plain.ends === "date") out.push(plain);
        else if (at) out.push({ ...plain, ends: "date", at: at.toISOString() });
      } else if (plain.type === "ask_review") {
        const items = (await order())?.toReview;
        if (items?.length) out.push({ ...plain, items } as FilledAsk);
      } else if (plain.type === "button" && orderLink(plain.href) && !(await order())?.[orderLink(plain.href)!]) continue;
      else if (plain.type === "button" && toAccount(plain.href) && !(await account())) continue;
      else if (plain.type === "columns") {
        const columns: Leaf[][] = [];
        for (const c of plain.columns) columns.push((await list(c, true)) as Leaf[]);
        // Columns that lost everything in them leave no gap behind.
        if (columns.some((c) => c.length) || !plain.columns.some((c) => c.length)) out.push({ ...plain, columns });
      } else out.push(plain);
    }
    return out;
  };
  return list(blocks, false);
}

const matches = async (filter: Filter, contactId: string) => (await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.id, contactId), await filterToSql(filter)))).length > 0;

/** The blocks as one person gets them. */
export async function blocksFor(blocks: Block[], who: Who, finder: ProductFinder, times: Times = {}): Promise<Block[]> {
  const used = new Set<string>();
  const known = new Map<string, boolean>();
  return build(
    blocks,
    async (b) => {
      const key = JSON.stringify(b.showTo!.filter);
      if (!known.has(key)) known.set(key, await matches(b.showTo!.filter, who.contactId));
      return known.get(key)!;
    },
    async (b) => {
      const found = await finder.find(b.source, who, b.max, used, b.only);
      for (const p of found) used.add(p.id);
      return found;
    },
    () => finder.order(who),
    times,
    async () => (await getHubSettings()).on,
  );
}

const STAND_IN = (i: number): Shown => ({ id: `sample${i}`, externalId: "", name: `Product ${i + 1}`, price: "", image: null, url: "https://example.com/product" });
/** The blocks with every part shown and real products from the shop, for previews, tests and approval. */
export async function sampleBlocks(blocks: Block[], finder: ProductFinder): Promise<Block[]> {
  const used = new Set<string>();
  return build(
    blocks,
    async () => true,
    async (b) => {
      const n = b.source === "subject" ? 1 : b.max;
      const only = OWN_SOURCES.includes(b.source) ? undefined : b.only;
      let found = await finder.sample(n, used, only);
      if (!found.length) found = used.size ? await finder.sample(n, undefined, only) : only ? [] : Array.from({ length: n }, (_, i) => STAND_IN(i));
      for (const p of found) used.add(p.id);
      return found;
    },
    async () => SAMPLE_ORDER,
    { codeEnds: new Date(Date.now() + 3 * 86_400_000) },
  );
}

/** Every part, without the products that are only known per person. For finding the links everyone may get. */
export const sharedBlocks = (blocks: Block[]): Promise<Block[]> => build(blocks, async () => true, async () => [], async () => null, {});
