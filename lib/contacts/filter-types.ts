// Filter types, safe to import in browser code (no database imports).
import { GROUP_LABEL, type CustomerGroup } from "@/lib/predictions/groups";
import { makeT, type T } from "@/lib/i18n/translate";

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
  /** Stopped reading, by the owner's rule (lib/contacts/quiet.ts). */
  | { type: "quiet"; op: "is" | "is_not" }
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
/** English when no `t` is given: agents read these too. */
const EN = makeT("en", {});
/** `days` 0 means ever. Numbers go in as written, so 1000 stays 1000. */
const lately = (days?: number) => ({ days: days ?? 0, d: String(days ?? 0) });
function conditionInWords(c: Condition | Filter, t: T): string {
  if (isGroup(c)) {
    const list = c.conditions.map((x) => conditionInWords(x, t)).join("; ");
    return c.match === "any" ? t("(any of: {list})", { list }) : t("(all of: {list})", { list });
  }
  if (c.type === "tag") return c.op === "has" ? t('has the tag "{tag}"', { tag: c.tag }) : t('does not have the tag "{tag}"', { tag: c.tag });
  switch (c.type) {
    case "orders":
      if (c.count === 0 && c.op !== "at_least")
        return t("{days, plural, =0 {placed no orders} one {placed no orders in the last {d} day} other {placed no orders in the last {d} days}}", lately(c.days));
      return t(
        "placed {op, select, at_least {at least} at_most {at most} other {exactly}} {count, plural, one {{n} order} other {{n} orders}}{days, plural, =0 {} one { in the last {d} day} other { in the last {d} days}}",
        { op: c.op, count: c.count, n: String(c.count), ...lately(c.days) },
      );
    case "spent":
      return t("spent {op, select, at_least {at least} other {at most}} {amount}{days, plural, =0 {} one { in the last {d} day} other { in the last {d} days}}", {
        op: c.op,
        amount: String(c.amount),
        ...lately(c.days),
      });
    case "bought": {
      const what = c.name ? { kind: "name", name: c.name, product: c.product } : { kind: "id", name: "", product: c.product };
      return c.op === "has"
        ? t('bought {kind, select, name {"{name}"} other {product {product}}}{days, plural, =0 {} one { in the last {d} day} other { in the last {d} days}}', { ...what, ...lately(c.days) })
        : t('did not buy {kind, select, name {"{name}"} other {product {product}}}{days, plural, =0 {} one { in the last {d} day} other { in the last {d} days}}', { ...what, ...lately(c.days) });
    }
    case "visited":
      return c.op === "has"
        ? t("visited your site{days, plural, =0 {} one { in the last {d} day} other { in the last {d} days}}", lately(c.days))
        : t("did not visit your site{days, plural, =0 {} one { in the last {d} day} other { in the last {d} days}}", lately(c.days));
    case "viewed_product":
      return c.op === "has"
        ? t('viewed a product with "{text}" in its name{days, plural, =0 {} one { in the last {d} day} other { in the last {d} days}}', { text: c.text, ...lately(c.days) })
        : t('did not view a product with "{text}" in its name{days, plural, =0 {} one { in the last {d} day} other { in the last {d} days}}', { text: c.text, ...lately(c.days) });
    case "email":
      return c.op === "opened"
        ? t("opened an email{days, plural, =0 {} one { in the last {d} day} other { in the last {d} days}}", lately(c.days))
        : c.op === "clicked"
          ? t("clicked in an email{days, plural, =0 {} one { in the last {d} day} other { in the last {d} days}}", lately(c.days))
          : t("opened no email{days, plural, =0 {} one { in the last {d} day} other { in the last {d} days}}", lately(c.days));
    case "churn_risk":
      return t("are at {risk, select, low {low} medium {medium} other {high}} risk of not ordering again", { risk: c.risk });
    case "customer_group":
      return t('are in the customer group "{group}"', { group: t(GROUP_LABEL[c.group]) });
    case "next_order":
      return t("are expected to order within {days, plural, one {{d} day} other {{d} days}}", lately(c.days));
    case "expected_spend":
      return t("are expected to spend at least {min} in the next 12 months", { min: String(c.min) });
    case "quiet":
      return c.op === "is" ? t("stopped reading your emails") : t("have not stopped reading your emails");
    case "added":
      return c.op === "within"
        ? t("was added{days, plural, =0 {} one { in the last {d} day} other { in the last {d} days}}", lately(c.days))
        : t("was added more than {days, plural, one {{d} day} other {{d} days}} ago", lately(c.days));
  }
  if (c.op === "is_set") return t("{field} is filled in", { field: c.field });
  if (c.op === "is_not_set") return t("{field} is empty", { field: c.field });
  const value = "value" in c ? c.value : "";
  return c.op === "equals"
    ? t('{field} is "{value}"', { field: c.field, value })
    : c.op === "not_equals"
      ? t('{field} is not "{value}"', { field: c.field, value })
      : t('{field} contains "{value}"', { field: c.field, value });
}

/** A filter as a sentence, so the owner can read who a campaign goes to. Pass the reader's `t` to show it in their language. */
export function describeFilter(filter: Filter | null, t: T = EN): string {
  if (!filter || filter.conditions.length === 0) return t("Everyone subscribed");
  const list = filter.conditions.map((c) => conditionInWords(c, t)).join("; ");
  return filter.match === "any" ? t("Subscribed people who match any of: {list}", { list }) : t("Subscribed people who match all of: {list}", { list });
}

export const emptyFilter = (): Filter => ({ version: 1, match: "all", conditions: [] });
