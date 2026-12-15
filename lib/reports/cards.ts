// The cards of the Reports page. Safe for the browser.
import { m } from "@/lib/i18n/translate";

export const CARDS = ["sales", "email", "funnel", "flows", "best", "products", "together", "first", "forms", "growth", "value", "cohorts", "risk", "delivery", "texts", "social"] as const;
export type CardId = (typeof CARDS)[number];

export const CARD: Record<CardId, { title: string; hint: string }> = {
  sales: { title: m("Where sales come from"), hint: m("All sales: campaigns, flows and the rest, new and returning customers.") },
  email: { title: m("Email"), hint: m("Sent, opened, clicked, bounced, day by day.") },
  funnel: { title: m("From sent to ordered"), hint: m("How many are left at each step.") },
  flows: { title: m("Sales by flow"), hint: m("What each flow sent and sold.") },
  best: { title: m("What worked best"), hint: m("The ten emails that sold most.") },
  products: { title: m("What sells"), hint: m("Pieces, orders, sales, and who bought it again.") },
  together: { title: m("Bought by the same people"), hint: m("Pairs of products, for emails and offers.") },
  first: { title: m("What a first purchase leads to"), hint: m("What people who began with a product spent in their first 90 days.") },
  forms: { title: m("Sales by form"), hint: m("Signups, and what those people ordered since.") },
  growth: { title: m("Audience growth"), hint: m("Who joined and who left, week by week.") },
  value: { title: m("What a customer is worth"), hint: m("Spent within 30 days to a year of the first order.") },
  cohorts: { title: m("Do new customers come back?"), hint: m("Month by month, the share who ordered again.") },
  risk: { title: m("Customers at risk"), hint: m("Who orders as usual, who is late, who is probably lost.") },
  delivery: { title: m("How mail services treat your emails"), hint: m("Gmail, Outlook, Yahoo and others.") },
  texts: { title: m("Other channels"), hint: m("SMS, WhatsApp and browser notifications sent.") },
  social: { title: m("Social"), hint: m("Posts, views and followers.") },
};

/** Cards built from a connected shop's orders. Without a shop they are not offered. */
export const SHOP_CARDS: readonly CardId[] = ["sales", "funnel", "best", "products", "together", "first", "value", "cohorts", "risk"];
/** Without a shop these cards read about messages, not sales. */
export const PLAIN: Partial<Record<CardId, { title: string; hint: string }>> = {
  flows: { title: m("Flows"), hint: m("What each flow sent, and who clicked.") },
  forms: { title: m("Signups by form"), hint: m("Who signed up through each form.") },
};
/** The card's name and hint, with or without a shop. */
export const cardText = (c: CardId, shop: boolean) => (shop ? CARD[c] : (PLAIN[c] ?? CARD[c]));

/** What someone sees until they choose. The rest is one click away. */
export const FIRST_CARDS: CardId[] = CARDS.filter((c) => !["together", "first", "forms"].includes(c));
const FIRST_PLAIN: CardId[] = ["email", "growth", "flows", "forms", "delivery", "texts", "social"];
export const firstCards = (shop: boolean): CardId[] => (shop ? FIRST_CARDS : FIRST_PLAIN);
/** The cards a person can see: their own choice, without shop cards when there is no shop, or the first board. */
export function cardsFor(chosen: CardId[], shop: boolean): CardId[] {
  const fit = shop ? chosen : chosen.filter((c) => !SHOP_CARDS.includes(c));
  return fit.length ? fit : firstCards(shop);
}

/** Only cards that exist, each once, in the order given. */
export const cleanCards = (raw: unknown): CardId[] => (Array.isArray(raw) ? [...new Set(raw)].filter((c): c is CardId => (CARDS as readonly unknown[]).includes(c)) : []);

/** Cards with a table to download. */
export const DOWNLOADS = ["sales", "email", "flows", "best", "products", "together", "first", "forms", "growth", "value", "cohorts", "delivery", "social"] as const satisfies readonly CardId[];
export type Download = (typeof DOWNLOADS)[number];
export const isDownload = (v: unknown): v is Download => (DOWNLOADS as readonly unknown[]).includes(v);
