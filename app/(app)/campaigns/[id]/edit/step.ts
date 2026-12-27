// One step up or down for the chosen block, for people who do not drag.
import type { Block } from "@/lib/email/blocks";
import { findBlock, moveBlock } from "@/lib/email/tree";

/** Where the step leads: past its neighbour, into the columns beside it, over to the next column, or out of the columns. */
export type Way = "past" | "in" | "over" | "out";
/** As many blocks as lib/email/blocks.ts allows in one column. One more, and the email would not be saved. */
const FULL = 20;

/** The email after one step, or null when there is no further to go. The way back leads through the same places. */
export function stepOf(blocks: Block[], id: string, by: -1 | 1): { blocks: Block[]; way: Way } | null {
  const at = findBlock(blocks, id);
  if (!at) return null;
  const to = (place: string, index: number, way: Way) => ({ blocks: moveBlock(blocks, id, place, index), way });
  const past = () => to(at.place, at.index + (by < 0 ? -1 : 2), "past");
  /** The first column with room, seen from `from` in the direction of the step: in at its near end. */
  const column = (parent: Block, from: number, way: Way) => {
    if (parent.type !== "columns") return null;
    for (let i = from; i >= 0 && i < parent.columns.length; i += by) if (parent.columns[i].length < FULL) return to(`${parent.id}:${i}`, by < 0 ? parent.columns[i].length : 0, way);
    return null;
  };
  const atEdge = by < 0 ? at.index === 0 : at.index === at.count - 1;
  if (at.place === "root") {
    if (atEdge) return null;
    const next = blocks[at.index + by];
    // Columns cannot stand in columns.
    return (at.block.type !== "columns" && next.type === "columns" && column(next, by < 0 ? next.columns.length - 1 : 0, "in")) || past();
  }
  if (!atEdge) return past();
  const [parentId, n] = at.place.split(":");
  const parent = findBlock(blocks, parentId)!;
  return column(parent.block, Number(n) + by, "over") ?? to("root", parent.index + (by < 0 ? 0 : 1), "out");
}
