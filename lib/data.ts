// Fake data for the dummy app. The shop is an invented tea store, "Fern & Kettle".
import type { Tone } from "@/components/ui";

export const eur = (n: number) =>
  new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR", maximumFractionDigits: 0 }).format(n);
export const int = (n: number) => new Intl.NumberFormat("en-IE").format(n);

// 30 days of revenue, deterministic so server and browser agree
const wave = (i: number, base: number, amp: number, k: number) =>
  Math.round(base + amp * Math.sin(i / k) + (amp / 2) * Math.sin(i * 1.7) + i * (base / 60));
export const days = Array.from({ length: 30 }, (_, i) => i);
export const storeRevenue = days.map((i) => wave(i, 2900, 520, 3.1));
export const millRevenue = days.map((i) => wave(i, 1050, 300, 2.4));

export const stream = [
  { label: "Sent", value: 184200, display: "184,200" },
  { label: "Delivered", value: 181990, display: "181,990" },
  { label: "Opened", value: 83700, display: "83,700" },
  { label: "Clicked", value: 9870, display: "9,870" },
  { label: "Ordered", value: 1412, display: "1,412" },
];

export type Channel = "Email" | "SMS" | "Push" | "WhatsApp";

export const campaigns: {
  name: string;
  channel: Channel;
  status: "Sent" | "Scheduled" | "Draft" | "Sending";
  segment: string;
  when: string;
  sent: number;
  open: number | null;
  click: number | null;
  revenue: number;
  test?: string;
}[] = [
  { name: "Winter oolong drop", channel: "Email", status: "Sent", segment: "Engaged 90 days", when: "3 Dec", sent: 18420, open: 51.2, click: 6.8, revenue: 8940, test: "Subject line B won" },
  { name: "Advent tin, last 200", channel: "SMS", status: "Sent", segment: "SMS subscribers", when: "2 Dec", sent: 3210, open: null, click: 14.1, revenue: 4315 },
  { name: "Gift guide for tea people", channel: "Email", status: "Sending", segment: "All subscribers", when: "Today 16:00", sent: 9105, open: 38.4, click: 4.1, revenue: 1220 },
  { name: "Matcha restock alert", channel: "Push", status: "Scheduled", segment: "Viewed matcha, 30 days", when: "8 Dec 09:00", sent: 0, open: null, click: null, revenue: 0 },
  { name: "Free shipping weekend", channel: "Email", status: "Scheduled", segment: "Likely to buy this week", when: "12 Dec, best time per person", sent: 0, open: null, click: null, revenue: 0 },
  { name: "Order ready for pickup", channel: "WhatsApp", status: "Draft", segment: "Dublin store pickup", when: "Not scheduled", sent: 0, open: null, click: null, revenue: 0 },
  { name: "Black Friday early access", channel: "Email", status: "Sent", segment: "VIP, 3+ orders", when: "26 Nov", sent: 2140, open: 68.9, click: 19.3, revenue: 12870, test: "Send time test" },
  { name: "November tea letter", channel: "Email", status: "Sent", segment: "All subscribers", when: "14 Nov", sent: 21380, open: 44.0, click: 3.2, revenue: 2610 },
];

export const flows: {
  id: string;
  name: string;
  trigger: string;
  status: "Live" | "Paused" | "Draft";
  steps: string;
  entered: number;
  placedOrder: number;
  revenue: number;
  trend: number[];
}[] = [
  { id: "cart", name: "Abandoned cart", trigger: "Started checkout, no order in 1 hour", status: "Live", steps: "3 emails, 1 SMS", entered: 2840, placedOrder: 13.4, revenue: 14210, trend: [4, 6, 5, 8, 7, 9, 11, 10, 12] },
  { id: "welcome", name: "Welcome series", trigger: "Subscribed through any form", status: "Live", steps: "4 emails", entered: 1912, placedOrder: 9.1, revenue: 6480, trend: [5, 5, 6, 6, 7, 6, 8, 8, 9] },
  { id: "browse", name: "Browse abandonment", trigger: "Viewed a product twice, no cart", status: "Live", steps: "2 emails", entered: 5120, placedOrder: 3.2, revenue: 3905, trend: [3, 4, 3, 5, 4, 4, 6, 5, 6] },
  { id: "post", name: "After first order", trigger: "First order fulfilled", status: "Live", steps: "2 emails, review request", entered: 880, placedOrder: 17.8, revenue: 4120, trend: [2, 3, 3, 4, 4, 6, 5, 7, 7] },
  { id: "winback", name: "Win back", trigger: "Churn risk moves to high", status: "Paused", steps: "2 emails, 1 SMS", entered: 640, placedOrder: 5.5, revenue: 1310, trend: [6, 5, 5, 4, 4, 3, 3, 3, 2] },
  { id: "restock", name: "Refill reminder", trigger: "Predicted next order date minus 5 days", status: "Draft", steps: "1 email, 1 push", entered: 0, placedOrder: 0, revenue: 0, trend: [0, 0, 0, 0, 0, 0, 0, 0, 0] },
];

export const segments: { name: string; rule: string; size: number; growth: number; kind: "Rule" | "Predicted" | "Lifecycle" }[] = [
  { name: "Engaged 90 days", rule: "Opened or clicked in the last 90 days", size: 18420, growth: 4.2, kind: "Rule" },
  { name: "VIP, 3+ orders", rule: "Placed 3 or more orders, spent over €150", size: 2140, growth: 2.8, kind: "Rule" },
  { name: "Likely to buy this week", rule: "Predicted next order within 7 days", size: 1385, growth: 11.0, kind: "Predicted" },
  { name: "High churn risk", rule: "Churn risk above 70%, has ordered before", size: 964, growth: -3.1, kind: "Predicted" },
  { name: "Champions", rule: "Bought recently, buys often, spends most", size: 1120, growth: 1.9, kind: "Lifecycle" },
  { name: "Viewed matcha, 30 days", rule: "Viewed any product in Matcha, no order", size: 3260, growth: 7.4, kind: "Rule" },
  { name: "SMS subscribers", rule: "Has SMS consent", size: 3210, growth: 5.6, kind: "Rule" },
];

export const contacts: {
  name: string;
  email: string;
  city: string;
  stage: string;
  stageTone: Tone;
  orders: number;
  spent: number;
  clv: number;
  churn: number;
  nextOrder: string;
  channels: Channel[];
  lastSeen: string;
}[] = [
  { name: "Aoife Brennan", email: "aoife.brennan@example.com", city: "Dublin", stage: "Champion", stageTone: "leaf", orders: 11, spent: 612, clv: 1480, churn: 6, nextOrder: "in 4 days", channels: ["Email", "SMS"], lastSeen: "2 hours ago" },
  { name: "Jonas Lindqvist", email: "jonas.l@example.com", city: "Malmö", stage: "Loyal", stageTone: "blue", orders: 6, spent: 298, clv: 720, churn: 14, nextOrder: "in 12 days", channels: ["Email"], lastSeen: "Yesterday" },
  { name: "Priya Raman", email: "priya.raman@example.com", city: "Leeds", stage: "At risk", stageTone: "stamp", orders: 4, spent: 187, clv: 240, churn: 78, nextOrder: "unlikely", channels: ["Email", "SMS"], lastSeen: "71 days ago" },
  { name: "Mateo Ferrer", email: "mateo@example.com", city: "Valencia", stage: "New", stageTone: "wheat", orders: 1, spent: 34, clv: 190, churn: 41, nextOrder: "in 26 days", channels: ["Email", "Push"], lastSeen: "3 days ago" },
  { name: "Hana Novák", email: "hana.novak@example.com", city: "Brno", stage: "Loyal", stageTone: "blue", orders: 5, spent: 266, clv: 610, churn: 19, nextOrder: "in 9 days", channels: ["Email", "WhatsApp"], lastSeen: "Today" },
  { name: "Callum Reid", email: "callum.reid@example.com", city: "Glasgow", stage: "Window shopper", stageTone: "grey", orders: 0, spent: 0, clv: 58, churn: 0, nextOrder: "first order 22% likely", channels: ["Email"], lastSeen: "5 days ago" },
  { name: "Sofia Marchetti", email: "sofia.m@example.com", city: "Bologna", stage: "Champion", stageTone: "leaf", orders: 14, spent: 903, clv: 2105, churn: 4, nextOrder: "in 2 days", channels: ["Email", "SMS", "Push"], lastSeen: "1 hour ago" },
  { name: "Tomasz Wrona", email: "t.wrona@example.com", city: "Kraków", stage: "At risk", stageTone: "stamp", orders: 2, spent: 71, clv: 95, churn: 66, nextOrder: "unlikely", channels: ["Email"], lastSeen: "48 days ago" },
];

export const forms: { name: string; type: string; status: "Live" | "Paused" | "Draft"; views: number; signups: number; where: string; note?: string }[] = [
  { name: "10% off first order", type: "Popup", status: "Live", views: 41200, signups: 2390, where: "All pages, after 8 seconds", note: "Test running: wheel vs. plain offer" },
  { name: "Spin for a sample", type: "Wheel of fortune", status: "Live", views: 12840, signups: 1412, where: "Product pages, on exit" },
  { name: "Tea letter signup", type: "Embedded", status: "Live", views: 9800, signups: 372, where: "Footer and blog" },
  { name: "Back in stock", type: "Product page button", status: "Live", views: 3120, signups: 688, where: "Sold-out products" },
  { name: "Text me the deals", type: "SMS signup bar", status: "Paused", views: 5400, signups: 151, where: "Mobile only, top bar" },
  { name: "Quiz: find your tea", type: "Multi-step quiz", status: "Draft", views: 0, signups: 0, where: "Landing page /quiz" },
];

export const suggestions: { title: string; body: string; action: string; gain: string }[] = [
  { title: "964 customers are drifting away", body: "Their churn risk passed 70% this week. The win back flow is paused.", action: "Turn the flow back on", gain: "about €1,900 a month" },
  { title: "Your cart emails go out too late", body: "Shoppers who get the first email within 30 minutes order 22% more often than at 1 hour.", action: "Change the wait to 30 minutes", gain: "about €640 a month" },
  { title: "Matcha is back in stock on Monday", body: "3,260 people looked at matcha and did not buy. A campaign is drafted and waiting.", action: "Review the draft", gain: "about €2,300 once" },
];

export const integrations: { name: string; kind: string; status: "Connected" | "Available"; detail: string }[] = [
  { name: "Shopify", kind: "Store", status: "Connected", detail: "Orders, products and customers sync live" },
  { name: "WooCommerce", kind: "Store", status: "Available", detail: "Plugin for WordPress shops" },
  { name: "Vendure", kind: "Store", status: "Available", detail: "Plugin for headless shops" },
  { name: "Medusa", kind: "Store", status: "Available", detail: "Module for Medusa v2" },
  { name: "Amazon SES", kind: "Email sending", status: "Connected", detail: "eu-west-1, 50,000 a day" },
  { name: "Postmark", kind: "Email sending", status: "Available", detail: "Good for order emails" },
  { name: "Any SMTP server", kind: "Email sending", status: "Available", detail: "Bring your own mail server" },
  { name: "Twilio", kind: "SMS and WhatsApp", status: "Connected", detail: "Sender: FERNKETTLE" },
  { name: "Meta ads audiences", kind: "Ads", status: "Available", detail: "Push segments to Facebook and Instagram" },
  { name: "Google Ads audiences", kind: "Ads", status: "Available", detail: "Push segments to Customer Match" },
  { name: "Webhooks and API", kind: "Developers", status: "Connected", detail: "2 keys, 3 webhooks" },
  { name: "MCP server", kind: "Developers", status: "Connected", detail: "Lets AI agents run Inboxmill for you" },
];

// ---- Dashboard series: 180 days ending 5 Dec 2026, so every range has a previous period to compare with
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const N = 180;
const dayDate = (i: number) => new Date(Date.UTC(2026, 11, 5 - (N - 1 - i)));
export const dayLabels = Array.from({ length: N }, (_, i) => {
  const d = dayDate(i);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
});
const shape = (i: number, base: number, amp: number, k: number, grow: number) => {
  const weekend = dayDate(i).getUTCDay() % 6 === 0 ? 0.82 : 1;
  const blackFriday = i >= N - 12 && i <= N - 8 ? 1.9 : 1;
  return Math.round((base + amp * Math.sin(i / k) + (amp / 2) * Math.sin(i * 1.7) + i * grow) * weekend * blackFriday);
};
export const daily = {
  store: Array.from({ length: N }, (_, i) => shape(i, 2500, 420, 5.1, 4.2)),
  flows: Array.from({ length: N }, (_, i) => shape(i, 420, 90, 4.3, 1.9)),
  campaigns: Array.from({ length: N }, (_, i) => shape(i, 260, 190, 2.1, 1.1)),
  orders: Array.from({ length: N }, (_, i) => shape(i, 26, 7, 3.3, 0.11)),
  recipients: Array.from({ length: N }, (_, i) => shape(i, 4300, 1900, 2.1, 9)),
  subscribers: Array.from({ length: N }, (_, i) => 21480 + Math.round(i * 18.9 + 40 * Math.sin(i / 6))),
};

export const channelsSplit = [
  { name: "Email flows", share: 0.47, color: "#2347e6" },
  { name: "Email campaigns", share: 0.31, color: "#6f86f2" },
  { name: "SMS", share: 0.14, color: "#e9a93a" },
  { name: "Push", share: 0.05, color: "#1f8a5b" },
  { name: "WhatsApp", share: 0.03, color: "#9aa6ba" },
];

export const weeklyGrowth = [
  { week: "13 Oct", joined: 118, left: 21 },
  { week: "20 Oct", joined: 131, left: 18 },
  { week: "27 Oct", joined: 124, left: 26 },
  { week: "3 Nov", joined: 149, left: 22 },
  { week: "10 Nov", joined: 162, left: 31 },
  { week: "17 Nov", joined: 205, left: 28 },
  { week: "24 Nov", joined: 318, left: 47 },
  { week: "1 Dec", joined: 241, left: 33 },
];

export const upcoming = [
  { when: "Today, 16:00", name: "Gift guide for tea people", detail: "Email, sending now to 21,380", tone: "blue" as Tone },
  { when: "Mon 8 Dec, 09:00", name: "Matcha restock alert", detail: "Push to 3,260 people", tone: "wheat" as Tone },
  { when: "Fri 12 Dec", name: "Free shipping weekend", detail: "Email at each person's best time, 1,385 people", tone: "wheat" as Tone },
  { when: "Every day", name: "Abandoned cart flow", detail: "About 95 people enter a day", tone: "leaf" as Tone },
];
