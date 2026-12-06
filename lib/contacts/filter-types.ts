// Filter types, safe to import in browser code (no database imports).
export type Condition =
  | { type: "field"; field: string; op: "equals" | "not_equals" | "contains"; value: string }
  | { type: "field"; field: string; op: "is_set" | "is_not_set" }
  | { type: "tag"; op: "has" | "has_not"; tag: string };
export type Filter = { version: 1; match: "all" | "any"; conditions: (Condition | Filter)[] };

const isGroup = (c: Condition | Filter): c is Filter => "conditions" in c;
function conditionInWords(c: Condition | Filter): string {
  if (isGroup(c)) return `(${c.match} of: ${c.conditions.map(conditionInWords).join("; ")})`;
  if (c.type === "tag") return `${c.op === "has" ? "has" : "does not have"} the tag "${c.tag}"`;
  if (c.op === "is_set") return `${c.field} is filled in`;
  if (c.op === "is_not_set") return `${c.field} is empty`;
  return `${c.field} ${c.op === "equals" ? "is" : c.op === "not_equals" ? "is not" : "contains"} "${"value" in c ? c.value : ""}"`;
}

/** A filter as a sentence, so the owner can read who a campaign goes to. */
export function describeFilter(filter: Filter | null): string {
  if (!filter || filter.conditions.length === 0) return "Everyone subscribed";
  return `Subscribed people who match ${filter.match} of: ${filter.conditions.map(conditionInWords).join("; ")}`;
}

export const emptyFilter = (): Filter => ({ version: 1, match: "all", conditions: [] });
