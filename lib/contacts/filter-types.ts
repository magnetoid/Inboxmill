// Filter types, safe to import in browser code (no database imports).
import { GROUP_LABEL, type CustomerGroup } from "@/lib/predictions/groups";

export type Condition =
  | { type: "field"; field: string; op: "equals" | "not_equals" | "contains"; value: string }
  | { type: "field"; field: string; op: "is_set" | "is_not_set" }
  | { type: "tag"; op: "has" | "has_not"; tag: string }
  /** Orders that count (paid for), ever or in the last `days`. */
  | { type: "orders"; op: "at_least" | "at_most" | "exactly"; count: number; days?: number }
  /** Money spent, in the shop's currency. */
  | { type: "spent"; op: "at_least" | "at_most"; amount: number; days?: number }
  /** `product` is the shop's own product id. `name` is only there so the filter reads well. */
  | { type: "bought"; op: "has" | "has_not"; product: string; name?: string; days?: number }
  | { type: "visited"; op: "has" | "has_not"; days: number }
  | { type: "viewed_product"; op: "has" | "has_not"; text: string; days: number }
  | { type: "email"; op: "opened" | "clicked" | "not_opened"; days: number }
  | { type: "added"; op: "within" | "before"; days: number }
  /** From the predictions: only people who bought have one. */
  | { type: "churn_risk"; risk: "low" | "medium" | "high" }
  /** From recency, frequency and money: only people who bought are in one. */
  | { type: "customer_group"; group: CustomerGroup }
  /** The next order is expected within `days` from now. Overdue counts. */
  | { type: "next_order"; days: number }
  /** Expected spend in the next 12 months, in the shop's currency. */
  | { type: "expected_spend"; min: number };
export type Filter = { version: 1; match: "all" | "any"; conditions: (Condition | Filter)[] };

const isGroup = (c: Condition | Filter): c is Filter => "conditions" in c;
function conditionInWords(c: Condition | Filter): string {
  if (isGroup(c)) return `(${c.match} of: ${c.conditions.map(conditionInWords).join("; ")})`;
  if (c.type === "tag") return `${c.op === "has" ? "has" : "does not have"} the tag "${c.tag}"`;
  const lately = (days?: number) => (days ? ` in the last ${days} ${days === 1 ? "day" : "days"}` : "");
  const amount = (op: string) => (op === "at_least" ? "at least" : op === "at_most" ? "at most" : "exactly");
  switch (c.type) {
    case "orders":
      if (c.count === 0 && c.op !== "at_least") return `placed no orders${lately(c.days)}`;
      return `placed ${amount(c.op)} ${c.count} ${c.count === 1 ? "order" : "orders"}${lately(c.days)}`;
    case "spent":
      return `spent ${amount(c.op)} ${c.amount}${lately(c.days)}`;
    case "bought":
      return `${c.op === "has" ? "bought" : "did not buy"} ${c.name ? `"${c.name}"` : `product ${c.product}`}${lately(c.days)}`;
    case "visited":
      return `${c.op === "has" ? "visited" : "did not visit"} your site${lately(c.days)}`;
    case "viewed_product":
      return `${c.op === "has" ? "viewed" : "did not view"} a product with "${c.text}" in its name${lately(c.days)}`;
    case "email":
      return `${c.op === "opened" ? "opened an email" : c.op === "clicked" ? "clicked in an email" : "opened no email"}${lately(c.days)}`;
    case "churn_risk":
      return `are at ${c.risk} risk of not ordering again`;
    case "customer_group":
      return `are in the customer group "${GROUP_LABEL[c.group]}"`;
    case "next_order":
      return `are expected to order within ${c.days} ${c.days === 1 ? "day" : "days"}`;
    case "expected_spend":
      return `are expected to spend at least ${c.min} in the next 12 months`;
    case "added":
      return c.op === "within" ? `was added${lately(c.days)}` : `was added more than ${c.days} ${c.days === 1 ? "day" : "days"} ago`;
  }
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
