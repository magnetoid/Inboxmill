// What the customer page shows. Only what the way in allows: a link from an email may have been forwarded, so it never shows orders.
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { preferencesOf, type Topic } from "@/lib/contacts/topics";
import type { OrderShown } from "@/lib/email/order";
import type { Locale } from "@/lib/i18n/locales";
import { m } from "@/lib/i18n/translate";
import { money } from "@/lib/money";
import { getShop } from "@/lib/shop/connection";
import { productFinder, type Shown } from "@/lib/shop/personal";
import type { Person } from "./session";

const ORDERS = 20;
const VIEWED = 8;
export type HubOrder = OrderShown & { id: string; says: string };
export type Wish = { id: string; name: string; url: string | null; image: string | null; price: string; /** Before it went down. */ was: string; soldOut: boolean };
export type HubPage = { /** Null until they prove with a code that the inbox is theirs. */ orders: HubOrder[] | null; viewed: Shown[] | null; wishes: Wish[]; topics: (Topic & { wanted: boolean })[]; subscribed: boolean };

/** Where an order is, in words a customer uses. Empty when the shop uses a word of its own that we do not know. */
export function orderSays(status: string, stage: string | null): string {
  if (status === "cancelled") return m("Order cancelled");
  if (status === "refunded") return m("Money given back");
  if (stage === "delivered") return m("Delivered");
  if (stage === "shipped") return m("On its way");
  if (status === "processing") return m("We are preparing it");
  if (status === "completed") return m("Done");
  return status === "pending" || status === "on-hold" ? m("Waiting for payment") : "";
}

export async function wishesOf(contactId: string, locale: Locale): Promise<Wish[]> {
  const [{ rows }, shop] = await Promise.all([
    db.execute<{ id: string; name: string; url: string | null; image: string | null; price_cents: string | null; price_before_cents: string | null; in_stock: boolean | null }>(sql`
      select p.id, p.name, p.url, p.image, p.price_cents, p.price_before_cents, p.in_stock from wishlist_items w join products p on p.id = w.product_id
      where w.contact_id = ${contactId} and p.status = 'publish' order by w.created_at desc, w.id`),
    getShop(),
  ]);
  const say = (c: string | null) => (c === null ? "" : money(Number(c), shop?.currency ?? "EUR", locale));
  return rows.map((r) => ({ id: r.id, name: r.name, url: r.url, image: r.image, price: say(r.price_cents), was: r.price_cents !== null && Number(r.price_before_cents ?? 0) > Number(r.price_cents) ? say(r.price_before_cents) : "", soldOut: r.in_stock === false }));
}

export async function hubPage(person: Person, locale: Locale): Promise<HubPage> {
  const finder = productFinder(new Date(), locale);
  const sure = person.level === "code";
  const subscribed = person.status === "subscribed";
  const [orders, viewed, wishes, topics] = await Promise.all([
    sure ? finder.orders(person.contactId, ORDERS) : null,
    sure ? finder.find("viewed", { contactId: person.contactId, entryKey: "" }, VIEWED) : null,
    wishesOf(person.contactId, locale),
    subscribed ? preferencesOf(person.contactId) : [],
  ]);
  return { orders: orders && orders.map(({ status, stage, ...o }) => ({ ...o, says: orderSays(status, stage) })), viewed, wishes, topics, subscribed };
}
