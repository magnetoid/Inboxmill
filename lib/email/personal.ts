// Blocks that differ from person to person: products chosen for them, and blocks shown only to some people.
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { contacts } from "@/db/schema";
import { filterToSql } from "@/lib/contacts/filter";
import { describeFilter, type Filter } from "@/lib/contacts/filter-types";
import type { ProductFinder, Shown, Who } from "@/lib/shop/personal";
import { isHttpUrl, type Block, type Leaf, type ProductSource } from "./blocks";

type Products = Extract<Leaf, { type: "products" }>;
const every = (blocks: Block[]): Block[] => blocks.flatMap((b) => (b.type === "columns" ? [b, ...b.columns.flat()] : [b]));

/** Whether this email differs between people in more than its words. */
export const isPersonal = (blocks: Block[]) => every(blocks).some((b) => b.type === "products" || b.showTo);

export const SOURCE_WORDS: Record<ProductSource, string> = {
  cart: "what they left in their cart",
  subject: "the product the flow is about",
  for_you: "picks for them, from what they bought and looked at",
  viewed: "what they looked at lately",
  best_sellers: "best sellers they do not have yet",
  newest: "new products they do not have yet",
};
/** What the preview cannot show, in words, for whoever approves the email. */
export function describePersonal(blocks: Block[]): string[] {
  return every(blocks).flatMap((b) => [
    ...(b.type === "products" ? [`Up to ${b.max} ${b.max === 1 ? "product" : "products"}, different for each person: ${SOURCE_WORDS[b.source]}.`] : []),
    ...(b.showTo ? [`One ${b.type === "products" ? "products" : b.type} block goes only to “${b.showTo.name}”. ${describeFilter(b.showTo.filter)}.`] : []),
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

async function build(blocks: Block[], shown: (b: Block) => Promise<boolean>, products: (b: Products) => Promise<Shown[]>): Promise<Block[]> {
  const list = async (from: Block[], inColumn: boolean): Promise<Block[]> => {
    const out: Block[] = [];
    for (const b of from) {
      if (b.showTo && !(await shown(b))) continue;
      const { showTo: _, ...rest } = b;
      const plain = rest as Block;
      if (plain.type === "products") out.push(...layOut(await products(plain), plain, inColumn));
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

const matches = async (filter: Filter, contactId: string) => (await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.id, contactId), filterToSql(filter)))).length > 0;

/** The blocks as one person gets them. */
export async function blocksFor(blocks: Block[], who: Who, finder: ProductFinder): Promise<Block[]> {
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
      const found = await finder.find(b.source, who, b.max, used);
      for (const p of found) used.add(p.id);
      return found;
    },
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
      let found = await finder.sample(n, used);
      if (!found.length) found = used.size ? await finder.sample(n) : Array.from({ length: n }, (_, i) => STAND_IN(i));
      for (const p of found) used.add(p.id);
      return found;
    },
  );
}

/** Every part, without the products that are only known per person. For finding the links everyone may get. */
export const sharedBlocks = (blocks: Block[]): Promise<Block[]> => build(blocks, async () => true, async () => []);
