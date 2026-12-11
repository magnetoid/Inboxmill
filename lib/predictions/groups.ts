// Customer groups. Safe to import in browser code (no database imports).
export const CUSTOMER_GROUPS = ["champions", "loyal", "promising", "new", "at_risk", "lost"] as const;
export type CustomerGroup = (typeof CUSTOMER_GROUPS)[number];

export const GROUP_LABEL: Record<CustomerGroup, string> = { champions: "Champions", loyal: "Loyal", promising: "Promising", new: "New", at_risk: "At risk", lost: "Lost" };
export const GROUP_HINT: Record<CustomerGroup, string> = {
  champions: "Three orders or more, still ordering, and among the fifth who spent most.",
  loyal: "Three orders or more, and still ordering.",
  promising: "Two orders, and still ordering.",
  new: "One order, not long ago.",
  at_risk: "Later than usual with the next order.",
  lost: "Three times their usual gap has passed without an order.",
};

/**
 * Every buyer is in exactly one group, from how recently, how often and for how much they bought.
 * How recent counts against the person's own rhythm, so someone who orders once a year is not lost after three months.
 */
export function groupOf(p: { risk: "low" | "medium" | "high"; orders: number; cents: number }, topSpend: number): CustomerGroup {
  if (p.risk === "high") return "lost";
  if (p.risk === "medium") return "at_risk";
  if (p.orders === 1) return "new";
  if (p.orders === 2) return "promising";
  return p.cents >= topSpend ? "champions" : "loyal";
}
