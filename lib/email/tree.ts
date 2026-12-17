// Moving blocks around an email. A place is "root", or one column of a columns block: "<block id>:<column>".
import type { Block, Leaf } from "./blocks";

const mapLists = (blocks: Block[], fn: (list: Block[], place: string) => Block[]): Block[] =>
  fn(blocks, "root").map((b) => (b.type === "columns" ? { ...b, columns: b.columns.map((c, i) => fn(c, `${b.id}:${i}`) as Leaf[]) } : b));

export function findBlock(blocks: Block[], id: string): { block: Block; place: string; index: number; count: number } | null {
  const look = (list: Block[], place: string): ReturnType<typeof findBlock> => {
    for (const [index, block] of list.entries()) {
      if (block.id === id) return { block, place, index, count: list.length };
      if (block.type === "columns")
        for (const [i, c] of block.columns.entries()) {
          const hit = look(c, `${block.id}:${i}`);
          if (hit) return hit;
        }
    }
    return null;
  };
  return look(blocks, "root");
}

export const replaceBlock = (blocks: Block[], next: Block): Block[] => mapLists(blocks, (l) => l.map((b) => (b.id === next.id ? next : b)));
export const removeBlock = (blocks: Block[], id: string): Block[] => mapLists(blocks, (l) => l.filter((b) => b.id !== id));

/** Puts a block before `index` in a place. Columns cannot go inside columns; then nothing changes. */
export function insertBlock(blocks: Block[], block: Block, place: string, index: number): Block[] {
  if (block.type === "columns" && place !== "root") return blocks;
  let placed = false;
  const out = mapLists(blocks, (l, p) => {
    if (p !== place) return l;
    placed = true;
    return [...l.slice(0, index), block, ...l.slice(index)];
  });
  return placed ? out : blocks;
}

/** Several blocks at one place, in their order. When one of them cannot stand there, nothing changes. */
export function insertBlocks(blocks: Block[], list: Block[], place: string, index: number): Block[] {
  let out = blocks;
  for (const [i, b] of list.entries()) {
    const next = insertBlock(out, b, place, index + i);
    if (next === out) return blocks;
    out = next;
  }
  return out;
}

/** The place right after a block, or the end when there is none. `whole`: it cannot stand in a column, so it goes after the columns. */
export function spotAfter(blocks: Block[], id: string | null, whole: boolean): { place: string; index: number } {
  const hit = id ? findBlock(blocks, id) : null;
  if (!hit) return { place: "root", index: blocks.length };
  return whole && hit.place !== "root" ? spotAfter(blocks, hit.place.split(":")[0], true) : { place: hit.place, index: hit.index + 1 };
}

/** `index` counts as the list stood before the move. */
export function moveBlock(blocks: Block[], id: string, place: string, index: number): Block[] {
  const from = findBlock(blocks, id);
  if (!from) return blocks;
  if (from.block.type === "columns" && place !== "root") return blocks;
  return insertBlock(removeBlock(blocks, id), from.block, place, from.place === place && from.index < index ? index - 1 : index);
}

/** A copy with new ids throughout. */
export function copyBlock<T extends Block>(b: T, newId: () => string): T {
  return (b.type === "columns" ? { ...b, id: newId(), columns: b.columns.map((c) => c.map((x) => copyBlock(x, newId))) } : { ...b, id: newId() }) as T;
}

/** Every block changed by `fn`, also those inside columns. Columns come after what is in them. */
export const mapBlocks = (blocks: Block[], fn: (b: Block) => Block): Block[] =>
  blocks.map((b) => fn(b.type === "columns" ? { ...b, columns: b.columns.map((c) => mapBlocks(c, fn) as Leaf[]) } : b));
/** Every block, also those inside columns. */
export const everyBlock = (blocks: Block[]): Block[] => blocks.flatMap((b) => (b.type === "columns" ? [b, ...b.columns.flat()] : [b]));

/** The block as text, without ids and marks and with its parts in one order, so that two copies can be compared. */
const plain = (v: unknown, top: boolean): unknown => {
  if (Array.isArray(v)) return v.map((x) => plain(x, top));
  if (!v || typeof v !== "object") return v;
  return Object.fromEntries(Object.entries(v).filter(([k, x]) => x !== undefined && !(top && (k === "id" || k === "saved"))).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, plain(x, top && k === "columns")]));
};
/** Whether two blocks show the same, whatever their ids and whichever saved block they came from. */
export const sameBlock = (a: Block, b: Block): boolean => JSON.stringify(plain(a, true)) === JSON.stringify(plain(b, true));
/** A block to keep by itself: it is not a copy of another saved block, and nothing in it is. */
export const unmarked = <B extends Block>(b: B): B => mapBlocks([b], ({ saved: _, ...rest }) => rest as Block)[0] as B;
