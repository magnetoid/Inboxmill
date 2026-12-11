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
