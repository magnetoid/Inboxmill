// Ready-made flows. Each becomes a draft with its emails written, in the customers' language: the owner reads, changes and turns it on.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { flows } from "@/db/schema";
import { updateCampaign } from "@/lib/campaigns/service";
import type { Filter } from "@/lib/contacts/filter-types";
import type { Block } from "@/lib/email/blocks";
import { customerT } from "@/lib/i18n/server";
import { m, type T } from "@/lib/i18n/translate";
import { getShop, shopKeys } from "@/lib/shop/connection";
import { listSites } from "@/lib/site/sites";
import { createFlow, updateFlow, type Flow, type StepInput } from "./service";
import { needsShop, PLACEHOLDER, type Trigger, type WaitUnit } from "./types";

type Mail = { subject: string; preview: string; heading: string; body: string; /** Goes under the text. */ show?: "order" | "ask" | { products: "cart" | "viewed" | "for_you" | "best_sellers" | "newest" | "subject"; max: number }; button?: { label: string; to: "home" | "parcel" | "account" } };
type Part = { mail: Mail } | { wait: number; unit: WaitUnit } | { /** Until this time of day. */ clock: string } | { only: Filter };
export type ReadyFlow = {
  id: string;
  name: string;
  about: string;
  /** What has to be there before anyone enters it. */
  needs?: string;
  /** News of an order: the owner can let it reach people who are not subscribed. */
  aboutOrder?: boolean;
  /** Written for a shop's customers, whatever its trigger. */
  shop?: boolean;
  trigger: Trigger;
  parts: Part[];
};

const SCRIPT = m("Needs the site script on your shop.");
const WISHES = m("Needs a wish list button on your shop. Settings, under Customer page, shows how.");
const SHOP = m("Needs a connected shop.");

/** Words in single braces are personal fields: see FIELDS. */
export const READY_FLOWS: ReadyFlow[] = [
  {
    id: "welcome",
    name: m("Welcome"),
    about: m("Three emails for a new subscriber: hello at once, what to expect after two days, and a question three days later."),
    trigger: { type: "subscribed" },
    parts: [
      { mail: { subject: m("Welcome##greeting"), preview: m("Good to have you here. This is what to expect."), heading: m("Welcome##greeting"), body: m("Hi {name},\n\nThank you for signing up. You will hear from us when there is something worth telling.\n\nIf you have a question, just reply to this email: a person reads it."), button: { label: m("Visit our site"), to: "home" } } },
      { wait: 2, unit: "days" },
      { mail: { subject: m("What comes next"), preview: m("How often we write, and what about."), heading: m("What comes next"), body: m("Hi {name},\n\nA quick word on what to expect. We write when we have something worth your time, and we keep it short.\n\nIf you ever want fewer emails, the link at the bottom of each one lets you choose.") } },
      { wait: 3, unit: "days" },
      { mail: { subject: m("What would you like to hear about?"), preview: m("Reply to this email and a person answers."), heading: m("What would you like to hear about?"), body: m("Hi {name},\n\nWe would like to know what you hope to get from these emails. Just reply: a person reads every answer.") } },
    ],
  },
  {
    id: "welcome_shop",
    name: m("Welcome for a shop"),
    shop: true,
    about: m("Three emails for a new subscriber: hello at once, what people like after two days, and a question three days later."),
    trigger: { type: "subscribed" },
    parts: [
      { mail: { subject: m("Welcome to our shop"), preview: m("Good to have you here. This is what to expect."), heading: m("Welcome to our shop"), body: m("Hi {name},\n\nThank you for signing up. You will hear from us when there is something new, and now and then when something costs less.\n\nHave a look around, and if you have a question, just reply to this email."), button: { label: m("Visit the shop"), to: "home" } } },
      { wait: 2, unit: "days" },
      { mail: { subject: m("What people like most"), preview: m("Our best sellers, in one place."), heading: m("What people like most"), body: m("Hi {name},\n\nNot sure where to start? These are the things people buy again and again."), show: { products: "best_sellers", max: 4 }, button: { label: m("See everything"), to: "home" } } },
      { wait: 3, unit: "days" },
      { mail: { subject: m("Can we help you choose?"), preview: m("Reply to this email and a person answers."), heading: m("Can we help you choose?"), body: m("Hi {name},\n\nTell us what you are looking for and we will suggest something. Just reply to this email: a person reads it.") } },
    ],
  },
  {
    id: "cart",
    name: m("Something left in the cart"),
    about: m("Two emails for someone who put things in the cart and did not order: after two hours and a day later. An order stops it."),
    needs: SCRIPT,
    trigger: { type: "cart_abandoned", hours: 2 },
    parts: [
      { mail: { subject: m("You left something behind"), preview: m("Your cart is still here."), heading: m("Your cart is still here"), body: m("Hi {name},\n\nYou put this in your cart and did not finish. It is waiting for you."), show: { products: "cart", max: 3 }, button: { label: m("Back to the shop"), to: "home" } } },
      { wait: 1, unit: "days" },
      { mail: { subject: m("Still thinking about it?"), preview: m("Ask us anything before you decide."), heading: m("Still thinking about it?"), body: m("Hi {name},\n\nIf something stopped you, such as delivery, size or payment, reply to this email and we will help."), show: { products: "cart", max: 3 } } },
    ],
  },
  {
    id: "browse",
    name: m("Looked and did not buy"),
    about: m("One email with the products someone looked at, four hours later."),
    needs: SCRIPT,
    trigger: { type: "browse_abandoned", hours: 4 },
    parts: [{ mail: { subject: m("Want another look?"), preview: m("What you looked at today."), heading: m("Want another look?"), body: m("Hi {name},\n\nHere is what you looked at, in case you want to find it again."), show: { products: "viewed", max: 3 }, button: { label: m("Visit the shop"), to: "home" } } }],
  },
  {
    id: "wishlist",
    name: m("Still on your wish list"),
    about: m("One email about something a person put on their wish list three days ago and did not buy."),
    needs: WISHES,
    trigger: { type: "wishlist", days: 3 },
    parts: [{ mail: { subject: m("Still on your wish list: {product}"), preview: m("We kept it for you."), heading: m("Still on your wish list"), body: m("Hi {name},\n\nYou put {product} on your wish list. If you were waiting for the right moment, here it is again."), show: { products: "subject", max: 1 }, button: { label: m("See my wish list"), to: "account" } } }],
  },
  {
    id: "wishlist_low",
    name: m("Almost sold out"),
    about: m("Tells people when only three are left of something on their wish list."),
    needs: m("Needs a wish list button on your shop, and a shop that counts its stock: WooCommerce, Shopify or Payload."),
    trigger: { type: "wishlist_low", left: 3 },
    parts: [{ mail: { subject: m("{product} is almost sold out"), preview: m("It is on your wish list, and only a few are left."), heading: m("Only a few left"), body: m("Hi {name},\n\n{product} is on your wish list, and we have only a few left. If you want it, now is the time."), show: { products: "subject", max: 1 } } }],
  },
  {
    id: "confirmation",
    name: m("Order confirmation"),
    about: m("Sent for every paid order, with what was bought and the total. If your shop already sends one, turn that off first."),
    needs: SHOP,
    aboutOrder: true,
    trigger: { type: "order_placed", every: true },
    parts: [{ mail: { subject: m("Your order {order}"), preview: m("Thank you. We got your order."), heading: m("Thank you for your order"), body: m("Hi {name},\n\nWe got your order {order} from {date} and will let you know when it is on its way."), show: "order" } }],
  },
  {
    id: "shipped",
    name: m("On its way"),
    about: m("Sent when an order leaves your shop, with the tracking link if your shop has one."),
    needs: SHOP,
    aboutOrder: true,
    trigger: { type: "order_shipped" },
    parts: [{ mail: { subject: m("Your order {order} is on its way"), preview: m("It has left our shop."), heading: m("It is on its way"), body: m("Hi {name},\n\nYour order {order} has left our shop."), show: "order", button: { label: m("Follow the parcel"), to: "parcel" } } }],
  },
  {
    id: "thanks",
    name: m("Thank you"),
    about: m("A short personal letter, a day after someone's first order."),
    needs: SHOP,
    trigger: { type: "order_placed" },
    parts: [
      { wait: 1, unit: "days" },
      { mail: { subject: m("Thank you for your first order"), preview: m("From all of us."), heading: m("Thank you"), body: m("Hi {name},\n\nThank you for ordering from us. It means a lot to a shop like ours.\n\nIf anything is not right with your order, reply to this email and we will sort it out.") } },
    ],
  },
  {
    id: "review",
    name: m("How do you like it?"),
    about: m("Two weeks after an order is sent, asks for a review: five stars under each product, and a page to write on. You decide what is published."),
    needs: SHOP,
    trigger: { type: "order_shipped" },
    parts: [
      { wait: 14, unit: "days" },
      { mail: { subject: m("How do you like it?"), preview: m("Two words are enough."), heading: m("How do you like it?"), body: m("Hi {name},\n\nYour order has been with you for a while now. How is it? Click the stars to tell us, and add a word or two if you like: what is good, and what could be better."), show: "ask" } },
    ],
  },
  {
    id: "together",
    name: m("What goes well with it"),
    about: m("Ten days after each order, products that people with the same taste bought."),
    needs: SHOP,
    trigger: { type: "order_placed", every: true },
    parts: [
      { wait: 10, unit: "days" },
      { mail: { subject: m("This goes well with your order"), preview: m("Picked for you."), heading: m("Picked for you"), body: m("Hi {name},\n\nPeople who bought the same things also liked these."), show: { products: "for_you", max: 4 }, button: { label: m("Visit the shop"), to: "home" } } },
    ],
  },
  {
    id: "refill",
    name: m("Running out"),
    about: m("A reminder three days before something people buy again and again runs out. Inboxmill learns how long it lasts from your orders."),
    needs: m("Needs a connected shop with people who bought the same product again."),
    trigger: { type: "replenish", daysBefore: 3 },
    parts: [{ mail: { subject: m("Running low on {product}?"), preview: m("Order now and you will not be without it."), heading: m("Time for more?"), body: m("Hi {name},\n\nBy our count you are almost out of {product}. Order today and you will not be without it."), show: { products: "subject", max: 1 } } }],
  },
  {
    id: "winback",
    name: m("We miss you"),
    about: m("Two emails for someone who has not ordered for 90 days. An order stops it."),
    needs: SHOP,
    trigger: { type: "no_order", days: 90 },
    parts: [
      { mail: { subject: m("It has been a while"), preview: m("See what is new since your last order."), heading: m("It has been a while"), body: m("Hi {name},\n\nA few things have changed since your last order. Here is what is new."), show: { products: "newest", max: 4 }, button: { label: m("See what is new"), to: "home" } } },
      { wait: 14, unit: "days" },
      { mail: { subject: m("Picked for you"), preview: m("From what you liked before."), heading: m("Picked for you"), body: m("Hi {name},\n\nWe looked at what you bought before and chose these for you."), show: { products: "for_you", max: 4 }, button: { label: m("Visit the shop"), to: "home" } } },
    ],
  },
  {
    id: "goodbye",
    name: m("Shall we keep writing?"),
    about: m("Once a year, asks people who opened nothing for half a year if they still want your emails. Keeps your list healthy."),
    trigger: { type: "date", field: "created_at", daysBefore: 0 },
    parts: [
      // People come in right after midnight.
      { clock: "09:00" },
      { only: { version: 1, match: "all", conditions: [{ type: "email", op: "not_opened", days: 180 }, { type: "added", op: "before", days: 180 }] } },
      { mail: { subject: m("Shall we keep writing to you?"), preview: m("One click and we know."), heading: m("Shall we keep writing?"), body: m("Hi {name},\n\nYou have not opened our emails for a while, and we do not want to fill your inbox.\n\nIf you still want to hear from us, click below. If not, unsubscribe at the bottom of this email. Both are fine."), button: { label: m("Yes, keep writing"), to: "home" } } },
    ],
  },
  {
    id: "birthday",
    name: m("Birthday"),
    about: m("One email on the day, every year."),
    needs: m("Needs a contact field called “birthday” with a date, for example 1990-05-14."),
    trigger: { type: "date", field: "birthday", daysBefore: 0 },
    parts: [
      // People come in right after midnight.
      { clock: "09:00" },
      { mail: { subject: m("Happy birthday"), preview: m("Have a lovely day."), heading: m("Happy birthday"), body: m("Hi {name},\n\nAll of us wish you a lovely day.") } },
    ],
  },
  {
    id: "vip",
    name: m("Best customers"),
    shop: true,
    about: m("A personal thank-you when you give someone the tag “vip”."),
    trigger: { type: "tag_added", tag: "vip" },
    parts: [{ mail: { subject: m("You are one of our best customers"), preview: m("A thank-you, and one request."), heading: m("Thank you"), body: m("Hi {name},\n\nYou are one of our best customers, and we wanted you to know that we noticed.\n\nIs there something you would like us to sell, or do better? Reply to this email: it goes straight to us.") } }],
  },
];

/** Needs a shop: written for its customers, started by its orders, or showing its products. */
export const shopFlow = (r: ReadyFlow): boolean => !!r.shop || needsShop(r.trigger) || r.parts.some((p) => "mail" in p && !!p.mail.show);
/** The ready-made flows that work here: all of them with a shop, the plain ones without. */
export const readyFlows = (shop: boolean): ReadyFlow[] => (shop ? READY_FLOWS : READY_FLOWS.filter((r) => !shopFlow(r)));

/** The shop's own address, or the site's. Without either a sample address, which the owner must change before turning the flow on. */
async function homeAddress(): Promise<string> {
  const shop = await getShop();
  if (shop) return (await shopKeys(shop).catch(() => null))?.storefront || shop.url;
  const [site] = await listSites();
  return site ? `https://${site}` : PLACEHOLDER;
}

function write(mail: Mail, t: T, home: string): { subject: string; previewText: string; blocks: Block[] } {
  const fields = { name: `{{first_name|${t("there")}}}`, order: "{{order_number}}", date: "{{order_date}}", product: "{{product}}" };
  const say = (text: string) => t(text, fields);
  const blocks: Block[] = [
    { id: "heading", type: "heading", text: say(mail.heading), align: "left" },
    { id: "text", type: "text", text: say(mail.body) },
  ];
  if (mail.show === "order") blocks.push({ id: "order", type: "order", pictures: true });
  else if (mail.show === "ask") blocks.push({ id: "ask", type: "ask_review", pictures: true });
  else if (mail.show) blocks.push({ id: "products", type: "products", source: mail.show.products, max: mail.show.max, perRow: mail.show.max > 1 ? 2 : 1, label: t("See it") });
  if (mail.button) blocks.push({ id: "button", type: "button", label: say(mail.button.label), href: mail.button.to === "parcel" ? "{{tracking_url}}" : mail.button.to === "account" ? "{{account_url}}" : home });
  return { subject: say(mail.subject), previewText: say(mail.preview), blocks };
}

/** Makes one as a draft. `name` is what the list shows; the emails are in the customers' language whatever it is. */
export async function makeReadyFlow(id: string, name?: string): Promise<Flow> {
  const ready = READY_FLOWS.find((r) => r.id === id);
  if (!ready) throw new Error(m("There is no ready-made flow with this name."));
  if (shopFlow(ready) && !(await getShop())) throw new Error(m("This flow needs a connected shop. Connect one in Settings first."));
  const [t, home] = [await customerT(), await homeAddress()];
  const f = await createFlow({ name: name ?? ready.name, trigger: ready.trigger });
  try {
    const steps: StepInput[] = ready.parts.map((p) => ("mail" in p ? { type: "email" } : "wait" in p ? { type: "wait", amount: p.wait, unit: p.unit } : "clock" in p ? { type: "clock", at: p.clock, days: [1, 2, 3, 4, 5, 6, 7] } : { type: "check", filter: p.only }));
    const made = await updateFlow(f.id, { steps });
    for (const [i, p] of ready.parts.entries()) {
      const s = made.steps[i];
      if ("mail" in p && s.type === "email") await updateCampaign(s.campaignId, write(p.mail, t, home));
    }
    return made;
  } catch (e) {
    await db.delete(flows).where(eq(flows.id, f.id));
    throw e;
  }
}
