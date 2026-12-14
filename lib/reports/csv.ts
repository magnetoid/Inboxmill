// The tables of Reports as CSV. Totals only: never an address or a name of a person.
import { deliveryByProvider } from "@/lib/campaigns/delivery";
import { overviewStats } from "@/lib/campaigns/stats";
import { csvCell } from "@/lib/contacts/export";
import { growth, paidIn } from "@/lib/home";
import { socialReport } from "@/lib/social/metrics";
import type { Download } from "./cards";
import { cohorts, report } from "./index";
import { boughtTogether, customerValue, firstPurchases, flowSales, formSales, productSales, sales, WINDOWS } from "./sales";

type Table = { head: string[]; rows: (string | number | null | undefined)[][] };
const money = (cents: number | null) => (cents === null ? null : (cents / 100).toFixed(2));

const TABLES: Record<Download, (days: number) => Promise<Table>> = {
  async sales(days) {
    const s = await sales(days);
    const row = (name: string, p: { orders: number; revenueCents: number }) => [name, p.orders, money(p.revenueCents), s.currency];
    return { head: ["source", "orders", "revenue", "currency"], rows: [row("all", s.all), row("campaigns", s.campaigns), row("flows", s.flows), row("not from an email", s.rest), row("new customers", s.fresh), row("returning customers", s.returning)] };
  },
  async email(days) {
    return { head: ["day", "sent", "opened", "clicked"], rows: (await overviewStats(days)).byDay.map((d) => [d.day, d.sent, d.opened, d.clicked]) };
  },
  async flows(days) {
    const { currency } = await paidIn();
    return { head: ["flow", "sent", "clicked", "orders", "revenue", "currency"], rows: (await flowSales(days)).map((f) => [f.name, f.sent, f.clicked, f.orders, money(f.revenueCents), currency]) };
  },
  async best(days) {
    const r = await report(days === 90 ? 90 : 30);
    return { head: ["email", "in_a_flow", "sent", "opened", "clicked", "orders", "revenue", "currency"], rows: r.top.map((c) => [c.name, c.flow ? "yes" : "no", c.sent, c.opened, c.clicked, c.orders, money(c.revenueCents), r.currency]) };
  },
  async products(days) {
    const { currency } = await paidIn();
    return { head: ["product_id", "product", "pieces", "orders", "revenue", "currency", "buyers_in_a_year", "bought_again"], rows: (await productSales(days, 5000)).map((p) => [p.product, p.name, p.pieces, p.orders, money(p.revenueCents), currency, p.buyers, p.again]) };
  },
  async together() {
    return { head: ["product", "other_product", "people"], rows: (await boughtTogether(1000)).map((p) => [p.one, p.other, p.people]) };
  },
  async first() {
    const { currency } = await paidIn();
    return { head: ["product_id", "first_product", "people", "ordered_again_in_90_days", "average_spent_in_90_days", "currency"], rows: (await firstPurchases(1000)).products.map((p) => [p.product, p.name, p.people, p.again, money(p.averageCents), currency]) };
  },
  async forms(days) {
    const { currency } = await paidIn();
    return { head: ["form", "signups", "orders", "revenue", "currency"], rows: (await formSales(days)).map((f) => [f.name, f.signups, f.orders, money(f.revenueCents), currency]) };
  },
  async growth() {
    return { head: ["week", "joined", "left"], rows: (await growth(12)).map((w) => [w.week, w.joined, w.left]) };
  },
  async value() {
    const v = await customerValue();
    return { head: ["first_order_in", "new_customers", "first_order", ...WINDOWS.map((d) => `within_${d}_days`), "currency"], rows: v.quarters.map((q) => [q.quarter, q.people, money(q.firstCents), ...q.after.map(money), v.currency]) };
  },
  async cohorts() {
    const all = await cohorts();
    const wide = Math.max(0, ...all.map((c) => c.later.length));
    return { head: ["first_order_in", "new_customers", "ordered_again", ...Array.from({ length: wide }, (_, i) => `month_${i + 1}`)], rows: all.map((c) => [c.month, c.buyers, c.again, ...Array.from({ length: wide }, (_, i) => c.later[i])]) };
  },
  async delivery(days) {
    return { head: ["mail_service", "sent", "bounced", "reported_spam", "opened", "clicked"], rows: (await deliveryByProvider(days)).map((d) => [d.provider, d.sent, d.bounced, d.complained, d.opened, d.clicked]) };
  },
  async social(days) {
    return { head: ["channel", "name", "followers", "gained", "posts", "views", "reactions"], rows: (await socialReport(days)).channels.map((c) => [c.platform, c.name, c.followers, c.gained, c.posts, c.views, c.engagement]) };
  },
};

/** One table, header first. A line that names a loss ("-3") stays a number; words that look like a formula do not run. */
export async function reportCsv(card: Download, days: number): Promise<string> {
  const { head, rows } = await TABLES[card](days);
  return [head, ...rows].map((r) => r.map((v) => (typeof v === "number" ? String(v) : csvCell(v))).join(",")).join("\r\n") + "\r\n";
}
