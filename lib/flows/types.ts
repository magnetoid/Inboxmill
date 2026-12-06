// Flow types, safe to import in browser code (no database imports).
import type { Filter } from "@/lib/contacts/filter-types";

export type Trigger = { type: "subscribed" } | { type: "tag_added"; tag: string } | { type: "order_placed" } | { type: "no_order"; days: number };
export type WaitUnit = "minutes" | "hours" | "days";
export type Step =
  | { id: string; type: "wait"; amount: number; unit: WaitUnit }
  | { id: string; type: "email"; campaignId: string }
  | { id: string; type: "sms"; text: string }
  | { id: string; type: "whatsapp"; text: string }
  | { id: string; type: "push"; title: string; text: string; url: string }
  | { id: string; type: "check"; filter: Filter };
export type FlowStatus = "draft" | "live" | "paused";

export function describeTrigger(t: Trigger): string {
  switch (t.type) {
    case "subscribed":
      return "When someone subscribes";
    case "tag_added":
      return `When someone gets the tag "${t.tag}"`;
    case "order_placed":
      return "When someone places an order";
    case "no_order":
      return `When someone has not ordered for ${t.days} days`;
  }
}

export const waitMinutes = (s: { amount: number; unit: WaitUnit }) => s.amount * (s.unit === "minutes" ? 1 : s.unit === "hours" ? 60 : 1440);
