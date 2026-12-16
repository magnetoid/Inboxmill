// How big things are, the same for the email and for the editor. Nothing here may touch the database.
export const SIZES = ["s", "m", "l"] as const;
export type Size = (typeof SIZES)[number];

/** The room inside an email, and the space on each side of a column. */
export const INSIDE = 552;
export const GAP = 12;

const HEADING: Record<Size, { wide: [number, number]; narrow: [number, number] }> = {
  s: { wide: [20, 26], narrow: [17, 22] },
  m: { wide: [26, 32], narrow: [20, 26] },
  l: { wide: [34, 40], narrow: [24, 30] },
};
/** A heading's letters and line in pixels. In a column they are smaller, the same in a wide one and the narrow one beside it. */
export const headingSize = (size: Size | undefined, width: number): [number, number] => HEADING[size ?? "m"][width < INSIDE * 0.75 ? "narrow" : "wide"];

export const BUTTON: Record<Size, { padding: string; fontSize: number }> = {
  s: { padding: "8px 16px", fontSize: 14 },
  m: { padding: "12px 22px", fontSize: 16 },
  l: { padding: "16px 30px", fontSize: 18 },
};

/** How much of the width each column takes. Two columns may have a wide side; three are always equal. */
export function shares(b: { columns: unknown[]; wide?: "left" | "right" }): number[] {
  if (b.columns.length === 2 && b.wide) return b.wide === "left" ? [2 / 3, 1 / 3] : [1 / 3, 2 / 3];
  return b.columns.map(() => 1 / b.columns.length);
}
/** The room for what is in a column, in pixels. */
export const columnWidth = (width: number, share: number) => Math.floor(width * share) - 2 * GAP;
