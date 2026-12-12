// Flow types, safe to import in browser code (no database imports).
import type { Filter } from "@/lib/contacts/filter-types";
import { makeT, type T } from "@/lib/i18n/translate";

const english = makeT("en", {});

export type Trigger =
  | { type: "subscribed" }
  | { type: "tag_added"; tag: string }
  /** With `every`, each paid order starts it. Without, a person goes through it once. */
  | { type: "order_placed"; every?: boolean }
  | { type: "order_shipped" }
  | { type: "order_delivered" }
  | { type: "order_refunded" }
  | { type: "order_cancelled" }
  /** A product someone bought before is about to run out (lib/shop/refill.ts). */
  | { type: "replenish"; daysBefore: number }
  | { type: "no_order"; days: number }
  | { type: "cart_abandoned"; hours: number }
  | { type: "browse_abandoned"; hours: number }
  | { type: "date"; field: string; daysBefore: number }
  | { type: "event"; name: string }
  /** Someone asked to hear when a sold-out product is back, and it is. */
  | { type: "back_in_stock" }
  /** A product someone looked at got at least this much cheaper. */
  | { type: "price_drop"; percent: number };
export type WaitUnit = "minutes" | "hours" | "days";
export type Step =
  | { id: string; type: "wait"; amount: number; unit: WaitUnit }
  | { id: string; type: "email"; campaignId: string }
  | { id: string; type: "sms"; text: string }
  | { id: string; type: "whatsapp"; text: string }
  | { id: string; type: "push"; title: string; text: string; url: string }
  | { id: string; type: "check"; filter: Filter }
  /** With `percent`, the split is by chance: that share of people takes the yes branch, whatever the filter says. */
  | { id: string; type: "split"; filter: Filter; percent?: number; yes: Step[]; no: Step[] };
export type FlowStatus = "draft" | "live" | "paused";
/** Triggers that may bring the same person in again, once for each new occasion. */
export const REPEATING: Trigger["type"][] = ["cart_abandoned", "browse_abandoned", "date", "event", "back_in_stock", "price_drop", "replenish"];
const ORDER_TRIGGERS: Trigger["type"][] = ["order_placed", "order_shipped", "order_delivered", "order_refunded", "order_cancelled"];
/** Only these can be about something the person did, and so go to people who are not subscribed. */
export const canBeTransactional = (type: Trigger["type"]) => ORDER_TRIGGERS.includes(type) || type === "event";
/** Messages people wait for: nobody is left out to compare with. */
export const nobodyHeldBack = (f: { trigger: Trigger; transactional: boolean }) => f.transactional || f.trigger.type === "back_in_stock";
export const MAX_DEPTH = 3;
/** Where the buttons of a ready-made flow lead when the shop is not known yet. */
export const PLACEHOLDER = "https://example.com";

/** What starts the flow, in a sentence. Without `t` it is English, as agents and the API read it. */
export function describeTrigger(tr: Trigger, t: T = english): string {
  switch (tr.type) {
    case "subscribed":
      return t("When someone subscribes");
    case "tag_added":
      return t('When someone gets the tag "{tag}"', { tag: tr.tag });
    case "order_placed":
      return tr.every ? t("Every time someone places an order") : t("When someone places an order");
    case "order_shipped":
      return t("When an order is on its way");
    case "order_delivered":
      return t("When an order is delivered");
    case "order_refunded":
      return t("When money for an order is given back");
    case "order_cancelled":
      return t("When an order is cancelled");
    case "replenish":
      return t("{n, plural, one {# day} other {# days}} before something they bought runs out", { n: tr.daysBefore });
    case "no_order":
      return t("When someone has not ordered for {n, plural, one {# day} other {# days}}", { n: tr.days });
    case "cart_abandoned":
      return t("When someone leaves items in their cart for {n, plural, one {# hour} other {# hours}}", { n: tr.hours });
    case "browse_abandoned":
      return t("When someone looks at a product and does not buy within {n, plural, one {# hour} other {# hours}}", { n: tr.hours });
    case "date":
      if (tr.field === "created_at")
        return tr.daysBefore
          ? t("{n, plural, one {# day} other {# days}} before the anniversary of signing up, every year", { n: tr.daysBefore })
          : t("On the anniversary of signing up, every year");
      return tr.daysBefore
        ? t('{n, plural, one {# day} other {# days}} before the date in "{field}", every year', { n: tr.daysBefore, field: tr.field })
        : t('On the date in "{field}", every year', { field: tr.field });
    case "event":
      return t('When the event "{name}" happens', { name: tr.name });
    case "back_in_stock":
      return t("When a product someone waits for is back in stock");
    case "price_drop":
      return t("When a product someone looked at gets at least {percent}% cheaper", { percent: tr.percent });
  }
}

/**
 * Which way chance sends a person: always the same way at the same split, so a step that runs twice after a crash, or a second
 * time through the flow, keeps them where they were.
 */
export function byChance(contactId: string, splitId: string, percent: number): boolean {
  let h = 2166136261;
  for (const ch of `${splitId}:${contactId}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  // One more mixing round: names that differ in one place must not land side by side.
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h % 100 < percent;
}

export const waitMinutes = (s: { amount: number; unit: WaitUnit }) => s.amount * (s.unit === "minutes" ? 1 : s.unit === "hours" ? 60 : 1440);

/** Every step, branches included, in reading order. */
export function allSteps(steps: Step[]): Step[] {
  return steps.flatMap((s) => (s.type === "split" ? [s, ...allSteps(s.yes), ...allSteps(s.no)] : [s]));
}

/** Where a step sits: the list it is in, its place there, and the lists around it, innermost first. */
type Place = { list: Step[]; at: number }[];
function placeOf(steps: Step[], id: string, outer: Place = []): Place | null {
  for (const [at, s] of steps.entries()) {
    const here = [{ list: steps, at }, ...outer];
    if (s.id === id) return here;
    if (s.type === "split") {
      const found = placeOf(s.yes, id, here) ?? placeOf(s.no, id, here);
      if (found) return found;
    }
  }
  return null;
}

export const findStep = (steps: Step[], id: string): Step | null => {
  const p = placeOf(steps, id);
  return p ? p[0].list[p[0].at] : null;
};

/** The step that comes after this one: the next in its list, or, at the end of a branch, the step after the split. "" is the end. */
export function stepAfter(steps: Step[], id: string): string | null {
  const p = placeOf(steps, id);
  if (!p) return null;
  for (const { list, at } of p) {
    const next = list[at + 1];
    if (next) return next.id;
  }
  return "";
}

/** The first step of a list, or what follows the split once the branch is empty. */
export function firstOf(steps: Step[], branch: Step[], splitId: string): string {
  return branch[0]?.id ?? stepAfter(steps, splitId) ?? "";
}

export const depthOf = (steps: Step[]): number => Math.max(0, ...steps.map((s) => (s.type === "split" ? 1 + Math.max(depthOf(s.yes), depthOf(s.no)) : 0)));
