// Filter types, safe to import in browser code (no database imports).
import { GROUP_LABEL, type CustomerGroup } from "@/lib/predictions/groups";
import { makeT, type T } from "@/lib/i18n/translate";
import { PROPERTY_LABEL, THINGS, type PropertyOp, type Thing } from "./things";

/** One test of a property of what happened. Numbers are written as text, as typed. */
export type Where = { property: string; op: PropertyOp; value: string };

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
  | { type: "expected_spend"; min: number }
  /** Did something so many times, ever or in the last `days`. `name` is the owner's own event, for "custom" only. All of `where` must fit. */
  | { type: "did"; what: Thing; name?: string; op: "at_least" | "at_most" | "exactly"; count: number; days?: number; where?: Where[] }
  /** Where the latest order with an address went. A country is two letters. */
  | { type: "place"; part: "country" | "city"; op: "is" | "is_not"; value: string }
  | { type: "consent"; channel: "email" | "sms" | "whatsapp" | "push"; op: "has" | "has_not" }
  /** Without `form`: through any form. */
  | { type: "signup_form"; op: "has" | "has_not"; form?: string; name?: string }
  /** By the name the category has in the shop. */
  | { type: "category"; op: "has" | "has_not"; category: string; days?: number }
  /** Only people who ordered have one. */
  | { type: "average_order"; op: "at_least" | "at_most"; amount: number }
  /**
   * In another saved filter, as that filter is now. `name` is only there so it reads well.
   * `filter` is never saved by people or agents: it is what was looked up, or what an approved ad audience froze. Null: it is gone.
   */
  | { type: "segment"; op: "in" | "not_in"; segment: string; name: string; filter?: Filter | null }
  /** 0 to 100, counted each night. Nobody fits before the first count. */
  | { type: "engagement"; op: "at_least" | "at_most"; score: number }
  | { type: "moved_group"; to: CustomerGroup; from?: CustomerGroup; days: number };
export type Filter = { version: 1; match: "all" | "any"; conditions: (Condition | Filter)[] };

export const isGroup = (c: Condition | Filter): c is Filter => "conditions" in c;
/** English when no `t` is given: agents read these too. */
const EN = makeT("en", {});
/** `days` 0 means ever. Numbers go in as written, so 1000 stays 1000. */
const lately = (days?: number) => ({ days: days ?? 0, d: String(days ?? 0) });
/** A country's name in the reader's language, from its two letters. */
export function countryName(code: string, locale: string): string {
  try {
    return new Intl.DisplayNames([locale === "sr" ? "sr-Latn" : locale], { type: "region" }).of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
}
function whereInWords(w: Where, t: T): string {
  const v = { property: PROPERTY_LABEL[w.property] ? t(PROPERTY_LABEL[w.property]) : w.property, value: w.value };
  switch (w.op) {
    case "is":
      return t('{property} is "{value}"', v);
    case "is_not":
      return t('{property} is not "{value}"', v);
    case "contains":
      return t('{property} contains "{value}"', v);
    case "at_least":
      return t("{property} is at least {value}", v);
    case "at_most":
      return t("{property} is at most {value}", v);
  }
}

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
    case "did": {
      const what = c.what === "custom" ? t('did "{name}"', { name: c.name ?? "" }) : t(THINGS[c.what].label);
      const where = c.where?.length ? t(", where {list}", { list: c.where.map((w) => whereInWords(w, t)).join(t(" and ")) }) : "";
      return c.count === 0
        ? t("{what}: never{days, plural, =0 {} one { in the last {d} day} other { in the last {d} days}}{where}", { what, where, ...lately(c.days) })
        : t("{what}: {op, select, at_least {at least} at_most {at most} other {exactly}} {count, plural, one {{n} time} other {{n} times}}{days, plural, =0 {} one { in the last {d} day} other { in the last {d} days}}{where}", {
            what,
            where,
            op: c.op,
            count: c.count,
            n: String(c.count),
            ...lately(c.days),
          });
    }
    case "place": {
      const place = c.part === "country" ? countryName(c.value, t.locale) : c.value;
      return c.op === "is" ? t("last ordered to {place}", { place }) : t("did not last order to {place}", { place });
    }
    case "consent": {
      const v = { channel: c.channel };
      return c.op === "has" ? t("agreed to {channel, select, email {email} sms {SMS} whatsapp {WhatsApp} other {notifications}}", v) : t("did not agree to {channel, select, email {email} sms {SMS} whatsapp {WhatsApp} other {notifications}}", v);
    }
    case "signup_form":
      if (!c.form) return c.op === "has" ? t("signed up through a form") : t("did not sign up through a form");
      return c.op === "has" ? t('signed up through the form "{name}"', { name: c.name ?? c.form }) : t('did not sign up through the form "{name}"', { name: c.name ?? c.form });
    case "category":
      return c.op === "has"
        ? t('bought something from "{category}"{days, plural, =0 {} one { in the last {d} day} other { in the last {d} days}}', { category: c.category, ...lately(c.days) })
        : t('bought nothing from "{category}"{days, plural, =0 {} one { in the last {d} day} other { in the last {d} days}}', { category: c.category, ...lately(c.days) });
    case "average_order":
      return t("spent {op, select, at_least {at least} other {at most}} {amount} per order on average", { op: c.op, amount: String(c.amount) });
    case "segment":
      return c.op === "in" ? t('are in the segment "{name}"', { name: c.name }) : t('are not in the segment "{name}"', { name: c.name });
    case "engagement":
      return t("have an engagement score of {op, select, at_least {at least} other {at most}} {score}", { op: c.op, score: String(c.score) });
    case "moved_group":
      return c.from
        ? t('came into the customer group "{to}" from "{from}"{days, plural, =0 {} one { in the last {d} day} other { in the last {d} days}}', { to: t(GROUP_LABEL[c.to]), from: t(GROUP_LABEL[c.from]), ...lately(c.days) })
        : t('came into the customer group "{to}"{days, plural, =0 {} one { in the last {d} day} other { in the last {d} days}}', { to: t(GROUP_LABEL[c.to]), ...lately(c.days) });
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

/** Conditions read from a connected shop's orders and products. Offered only with one; one already in a filter keeps working. */
export const SHOP_CONDITIONS: readonly Condition["type"][] = ["orders", "spent", "average_order", "bought", "category", "place", "viewed_product", "customer_group", "moved_group", "churn_risk", "next_order", "expected_spend"];
