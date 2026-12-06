// Filter types, safe to import in browser code (no database imports).
export type Condition =
  | { type: "field"; field: string; op: "equals" | "not_equals" | "contains"; value: string }
  | { type: "field"; field: string; op: "is_set" | "is_not_set" }
  | { type: "tag"; op: "has" | "has_not"; tag: string };
export type Filter = { version: 1; match: "all" | "any"; conditions: (Condition | Filter)[] };

export const emptyFilter = (): Filter => ({ version: 1, match: "all", conditions: [] });
