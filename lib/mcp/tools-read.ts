import { listTopics } from "@/lib/contacts/topics";
import { z } from "zod";
import { flowPeople, flowStepStats, getFlow, listFlows, type StepStat } from "@/lib/flows/service";
import { describeAbout, describeTrigger, type Rules, type Step } from "@/lib/flows/types";
import { listEndpoints } from "@/lib/events/endpoints";
import { listMembers } from "@/lib/team";
import { paidIn } from "@/lib/home";
import { boughtTogether, customerValue, firstPurchases, flowSales, formSales, productSales, sales, WINDOWS, type Part } from "@/lib/reports/sales";

/** Steps that read the same way they are written, for get_flow and update_flow. */
export function plainStep(s: Exclude<Step, { type: "wait" | "email" | "check" | "split" | "push" }>): Record<string, unknown> {
  switch (s.type) {
    case "webhook":
      return { id: s.id, type: s.type, address_id: s.endpointId };
    case "notify":
      return { id: s.id, type: s.type, member_id: s.memberId, text: s.text };
    default:
      return { ...s };
  }
}
/** The rules of a flow; filters in words. */
export const rulesOut = (r: Rules) => ({
  ...(r.only ? { only: describeFilter(r.only) } : {}),
  ...(r.about ? { about: r.about } : {}),
  ...(r.exit ? { exit: { ...(r.exit.ordered ? { ordered: true } : {}), ...(r.exit.filter ? { filter: describeFilter(r.exit.filter) } : {}) } } : {}),
  ...(r.again ? { again: r.again } : {}),
});
/** Every step carries its id: passing the steps back to update_flow with their ids keeps each waiting person's place. */
function readStepOut(s: Step): Record<string, unknown> {
  if (s.type === "wait") return { id: s.id, type: "wait", for: `${s.amount} ${s.unit}` };
  if (s.type === "email") return { id: s.id, type: "email", campaign_id: s.campaignId };
  if (s.type === "check") return { id: s.id, type: "continue only if", filter: describeFilter(s.filter) };
  if (s.type === "split") return { id: s.id, type: "split", if: s.percent ? `${s.percent}% of people, at random` : s.about ? describeAbout(s.about) : describeFilter(s.filter), ...(s.test ? { test: s.test } : {}), yes: s.yes.map(readStepOut), no: s.no.map(readStepOut) };
  if (s.type === "push") return { id: s.id, type: "push", title: s.title, text: s.text, url: s.url };
  return plainStep(s);
}
import { describeFilter } from "@/lib/contacts/filter-types";
import { count, desc, eq, ilike, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { orders, products, topicOptouts } from "@/db/schema";
import { contactOrders, shopOverview } from "@/lib/shop/stats";
import { COUNTED } from "@/lib/shop/link";
import { countRecipients, parseFilter, type Filter } from "@/lib/contacts/filter";
import { audienceCounts, getContact, hiddenPart, listContacts, listFieldNames, listTagNames } from "@/lib/contacts/service";
import { getSavedFilter, listSavedFilters } from "@/lib/contacts/saved-filters";
import { FILTER_HELP } from "@/lib/contacts/filter-help";
import { checkRefs, filterOptions } from "@/lib/contacts/filter-refs";
import { growthOf } from "@/lib/contacts/growth";
import { groupMovement } from "@/lib/predictions/moves";
import { versionB, campaignHtml, endsOf, getCampaign, listCampaignPage, listCampaigns, type Campaign, type CampaignRow } from "@/lib/campaigns/service";
import { campaignHoldout } from "@/lib/campaigns/holdout";
import { campaignStats, funnel, linkStats, listRecipients, listStats, OUTCOMES, overviewStats } from "@/lib/campaigns/stats";
import { contactWishes } from "@/lib/hub/wishlist";
import { applyMerge, SAMPLE_ACCOUNT, SAMPLE_COUPON, SAMPLE_PRODUCT } from "@/lib/email/merge";
import { SAMPLE_ORDER } from "@/lib/email/order";
import { listSavedBlocks } from "@/lib/email/saved-blocks";
import { listTemplates, STARTERS } from "@/lib/email/templates";
import { htmlToText } from "@/lib/email/render";
import { describeSendTime } from "@/lib/campaigns/timing-types";
import { getActiveProviderRow } from "@/lib/providers";
import { listDomains } from "@/lib/domains/service";
import { idArg, PAGE_SIZE, daysArg, pageArg, tool, ToolError } from "./tool";
import { brokenLinks, findingText, preflight } from "@/lib/campaigns/preflight";
import { deliveryByProvider } from "@/lib/campaigns/delivery";
import { makeT } from "@/lib/i18n/translate";
import { getPrediction } from "@/lib/predictions/compute";

const EN = makeT("en", {});
export const filterArg = z.unknown().describe(FILTER_HELP);

export function readFilter(raw: unknown): Filter {
  try {
    return parseFilter(raw);
  } catch {
    throw new ToolError("That is not a valid filter.");
  }
}

/** A filter whose ids are real, with the present names next to them: the owner reads those names. */
export async function namedFilter(raw: unknown): Promise<Filter> {
  const { filter, problems } = await checkRefs(readFilter(raw));
  if (problems.length) throw new ToolError(problems.join(" "));
  return filter;
}

/** Steps, rules or blocks with every filter in them checked: its ids are real and carry their present names. */
export async function withNames<V>(v: V): Promise<V> {
  if (!v || typeof v !== "object") return v;
  if (Array.isArray(v)) return (await Promise.all(v.map(withNames))) as V;
  if ("conditions" in v && "match" in v) return (await namedFilter(v)) as V;
  return Object.fromEntries(await Promise.all(Object.entries(v).map(async ([k, x]) => [k, await withNames(x)]))) as V;
}

type ContactLike = { id: string; email: string; firstName: string | null; lastName: string | null; status: string; tags: string[]; fields: unknown; source?: string | null; createdAt: Date; phone?: string | null; smsConsentAt?: Date | null; whatsappConsentAt?: Date | null; customerOnly?: boolean };
export const contactOut = (c: ContactLike) => ({
  id: c.id,
  email: c.email,
  first_name: c.firstName,
  last_name: c.lastName,
  status: c.status,
  ...(c.customerOnly ? { known_only_from_an_order: true } : {}),
  tags: c.tags,
  fields: c.fields ?? {},
  source: c.source ?? null,
  phone: c.phone ?? null,
  sms_consent: !!c.smsConsentAt,
  whatsapp_consent: !!c.whatsappConsentAt,
  added: c.createdAt.toISOString(),
});

const iso = (d: Date | null) => d?.toISOString() ?? null;
export const campaignOut = (c: CampaignRow) => ({
  id: c.id,
  name: c.name,
  status: c.status,
  subject: c.subject,
  preview_text: c.previewText,
  mode: c.mode,
  channel: c.channel,
  text: c.channel === "email" ? undefined : c.text,
  topic_id: c.topicId ?? null,
  coupon: c.coupon ? { ...c.coupon, code: c.couponCode ?? null, expires_at: c.couponExpiresAt?.toISOString() ?? null } : null,
  ab_test: c.abTest ? { subject_b: c.abTest.subjectB, preview_text_b: c.abTest.previewTextB, test_percent: c.abTest.testPercent, wait_hours: c.abTest.waitHours, metric: c.abTest.metric, blocks_b: c.abTest.blocksB ?? null, winner: c.abWinner ?? null } : null,
  send_time: describeSendTime(c.sendTime, c.sendHour),
  ignores_message_limit: c.ignoreLimit,
  held_back_percent: c.holdoutPercent,
  again_for_non_openers_of: c.resendOf,
  audience: c.resendOf ? "People who got an earlier campaign and did not open it" : c.filter == null ? "Everyone subscribed" : "A filter",
  filter: c.filter ?? null,
  scheduled_at: iso(c.scheduledAt),
  started_at: iso(c.startedAt),
  finished_at: iso(c.finishedAt),
  // The stored reason can quote the mail provider word for word (hosts, account ids). That is the owner's to read.
  pause_reason: c.pauseReason == null ? null : c.pauseReason.startsWith("Paused by agent key") ? c.pauseReason : "Sending stopped because of a problem. The owner can see the details in Inboxmill.",
  requested_send_at: iso(c.requestedSendAt),
  requested_at: iso(c.requestedAt),
  decline_reason: c.declineReason,
});

export async function mustGetCampaign(id: string): Promise<Campaign> {
  const c = await getCampaign(id);
  if (!c) throw new ToolError("No campaign with that id.");
  return c;
}

const STATUSES = ["draft", "awaiting_approval", "scheduled", "sending", "paused", "sent", "cancelled"] as const;

export const readTools = [
  tool({
    name: "list_sending_domains",
    title: "List sending domains",
    description: "The domains the owner sends email from, and whether their SPF, DKIM and DMARC records are in order, with what to fix.",
    access: "read",
    input: {},
    summary: () => "",
    run: async () => (await listDomains()).map((d) => ({ name: d.name, status: d.status, checked_at: d.checkedAt, spf: d.report?.spf ?? null, dkim: d.report?.dkim ?? null, dmarc: d.report?.dmarc ?? null })),
  }),
  tool({
    name: "list_templates",
    title: "List email templates",
    description: "Email layouts to start from. Pass the blocks of one to update_campaign, with your own words.",
    access: "read",
    input: {},
    summary: () => "",
    run: async () => [...(await listTemplates()), ...STARTERS].map((t) => ({ id: t.id, name: t.name, blocks: t.blocks })),
  }),
  tool({
    name: "list_saved_blocks",
    title: "List saved blocks",
    description: 'Blocks the owner keeps for many emails, such as a header. Put one in an email with { "type": "saved", "saved": "<id>" } among the blocks: the email gets a copy, and drafts follow when the owner changes the saved block. used_in: how many drafts and templates have it.',
    access: "read",
    input: {},
    summary: () => "",
    run: async () => (await listSavedBlocks()).map((b) => ({ id: b.id, name: b.name, block: b.block, used_in: b.emails })),
  }),
  tool({
    name: "get_overview",
    title: "Overview",
    description: "Start here. Audience counts, whether a mail provider is connected, how many campaigns wait for the owner's approval, and email numbers for the last 30 days.",
    access: "read",
    input: {},
    summary: () => "",
    async run() {
      const [audience, provider, o, all] = await Promise.all([audienceCounts(), getActiveProviderRow(), overviewStats(30), listCampaigns(["awaiting_approval"])]);
      return {
        audience,
        mail_provider_connected: !!provider,
        campaigns_waiting_for_approval: all.length,
        last_30_days: { sent: o.sent, delivered: o.delivered, opened: o.opened, clicked: o.clicked },
        note: "You can prepare campaigns. Only the owner can send: use request_send and the owner approves in Inboxmill.",
      };
    },
  }),
  tool({
    name: "search_contacts",
    title: "Search contacts",
    description: "Find contacts by text in name or email, by a filter, or both. Returns 50 per page, newest first.",
    access: "read",
    input: { query: z.string().max(200).optional().describe("Text to look for in email or name."), filter: filterArg.optional(), page: pageArg },
    summary: (a) => [a.query ? `query "${a.query}"` : "", a.filter ? "with a filter" : "", a.page ? `page ${a.page}` : ""].filter(Boolean).join(", "),
    async run(a) {
      const r = await listContacts({ search: a.query, filter: a.filter == null ? null : readFilter(a.filter), page: a.page ?? 1, pageSize: PAGE_SIZE });
      return { total: r.total, page: a.page ?? 1, page_size: PAGE_SIZE, contacts: r.rows.map(contactOut) };
    },
  }),
  tool({
    name: "get_contact",
    title: "Get a contact",
    description: "One contact with tags, extra fields, number of paid orders, money spent, what is on their wish list, and status (subscribed, pending while a website signup waits for confirmation, unsubscribed, bounced or complained). For people who bought, also a prediction: when the next order is expected, the risk of losing them, and expected spend. It is arithmetic on their order history, rough when based on one or two orders.",
    access: "read",
    input: { id: idArg("contact") },
    summary: (a) => `contact ${a.id}`,
    async run(a) {
      const c = await getContact(a.id);
      if (!c) throw new ToolError("No contact with that id.");
      const [bought, p, wished] = await Promise.all([contactOrders(c.id, 1), getPrediction(c.id), contactWishes(c.id)]);
      const prediction = p && { next_order_expected: p.nextOrderAt.toISOString(), days_between_orders: Math.round(p.gapDays), risk_of_losing: p.risk, customer_group: p.group, expected_spend_next_12_months: p.expectedCents / 100, based_on_orders: p.orders };
      return { ...contactOut(c), engagement_score: c.engagement, orders: bought.count, spent: bought.spentCents / 100, currency: bought.currency, wish_list: wished.map((w) => ({ product_id: w.externalId, name: w.name, added_at: w.addedAt.toISOString() })), prediction };
    },
  }),
  tool({
    name: "list_tags",
    title: "List tags",
    description: "All tag names in use.",
    access: "read",
    input: {},
    summary: () => "",
    run: async () => ({ tags: await listTagNames() }),
  }),
  tool({
    name: "list_fields",
    title: "List extra fields",
    description: "Names of the extra fields contacts have, for use in filters, and in emails as personal fields written like {{fields.country|fallback}}.",
    access: "read",
    input: {},
    summary: () => "",
    run: async () => ({ fields: await listFieldNames() }),
  }),
  tool({
    name: "list_filters",
    title: "List saved filters",
    description: "Saved filters with how many subscribed people each matches right now.",
    access: "read",
    input: {},
    summary: () => "",
    run: async () => ({ filters: (await listSavedFilters({ live: true })).map((f) => ({ id: f.id, name: f.name, filter: f.filter, people: f.count })) }),
  }),
  tool({
    name: "count_filter",
    title: "Count who a filter matches",
    description: "How many people would get a campaign with this filter: subscribed, not suppressed, and matching.",
    access: "read",
    input: { filter: filterArg },
    summary: () => "a filter",
    async run(a) {
      const filter = await namedFilter(a.filter);
      return { people: await countRecipients(filter), words: describeFilter(filter) };
    },
  }),
  tool({
    name: "prepare_filter",
    title: "Check a filter before saving it",
    description: "Turns your draft into a checked filter: says it in words the owner can read, with the present names of what it refers to, and how many people would get a campaign with it. Saves nothing: use save_filter for that.",
    access: "read",
    input: { filter: filterArg },
    summary: () => "a filter",
    async run(a) {
      const filter = await namedFilter(a.filter);
      return { filter, words: describeFilter(filter), people: await countRecipients(filter) };
    },
  }),
  tool({
    name: "list_filter_options",
    title: "List what a filter can name",
    description: "Tags, extra fields, product categories, the owner's own events with their properties, forms, saved filters, and the countries orders went to. Use these names and ids in a filter. Products are in list_products.",
    access: "read",
    input: {},
    summary: () => "",
    async run() {
      const o = await filterOptions({ products: 0 });
      return { tags: o.tags, fields: o.fields, categories: o.categories, events: o.events, forms: o.forms, saved_filters: o.segments, countries: o.countries };
    },
  }),
  tool({
    name: "filter_growth",
    title: "How a saved filter grew",
    description: "How many subscribed people a saved filter had on each day, up to 365 days back. Starts again when its conditions change, since it is other people then.",
    access: "read",
    input: { id: idArg("saved filter"), days: z.number().int().min(1).max(365).optional().describe("How far back. Default 30.") },
    summary: (a) => `saved filter ${a.id}`,
    async run(a) {
      const f = await getSavedFilter(a.id);
      if (!f) throw new ToolError("No saved filter with that id.");
      return { id: f.id, name: f.name, sizes: (await growthOf([f.id], a.days ?? 30)).get(f.id) };
    },
  }),
  tool({
    name: "customer_group_moves",
    title: "How people moved between customer groups",
    description: "Customer groups (champions, loyal, promising, new, at_risk, lost) now against some days ago: how many came into and left each, and the moves from one to another. from null: they became customers. Looked at once a night.",
    access: "read",
    input: { days: z.number().int().min(1).max(365).optional().describe("How far back. Default 30.") },
    summary: () => "",
    run: async (a) => groupMovement(a.days ?? 30),
  }),
  tool({
    name: "list_topics",
    title: "List topics",
    description: "The topics campaigns can be about, and how many people said no to each. Give a campaign a topic with update_campaign's topic_id.",
    access: "read",
    input: {},
    summary: () => "",
    async run() {
      const [all, out] = await Promise.all([listTopics(), db.select({ id: topicOptouts.topicId, n: sql<number>`count(*)::int` }).from(topicOptouts).groupBy(topicOptouts.topicId)]);
      const no = new Map(out.map((o) => [o.id, o.n]));
      return { topics: all.map((t) => ({ id: t.id, name: t.name, description: t.description, said_no: no.get(t.id) ?? 0 })) };
    },
  }),
  tool({
    name: "list_campaigns",
    title: "List campaigns",
    description: "Campaigns, newest first, with status and numbers. Optionally only one status.",
    access: "read",
    input: { status: z.enum(STATUSES).optional() },
    summary: (a) => (a.status ? `status ${a.status}` : ""),
    async run(a) {
      const { rows } = await listCampaignPage(a.status ? [a.status] : undefined, 1, 200);
      const stats = await listStats(rows.map((r) => r.id));
      return { campaigns: rows.map((c) => ({ ...campaignOut(c), filter: undefined, numbers: stats.get(c.id) ?? null })) };
    },
  }),
  tool({
    name: "get_campaign",
    title: "Get a campaign",
    description: "One campaign: content (blocks or HTML), audience, status, numbers, and the state of a send request (waiting, or declined with the owner's reason).",
    access: "read",
    input: { id: idArg("campaign") },
    summary: (a) => `campaign ${a.id}`,
    async run(a) {
      const c = await mustGetCampaign(a.id);
      return { ...campaignOut(c), blocks: c.mode === "blocks" ? c.blocks : undefined, html: c.mode === "html" ? c.html : undefined, numbers: await campaignStats(c.id) };
    },
  }),
  tool({
    name: "preview_campaign",
    title: "Preview a campaign",
    description: "The email as a sample person (Alex) would get it: rendered HTML and plain text. With an A/B test, version_b is the other version.",
    access: "read",
    input: { id: idArg("campaign") },
    summary: (a) => `campaign ${a.id}`,
    async run(a) {
      const c = await mustGetCampaign(a.id);
      const sample = { email: "alex@example.com", firstName: "Alex", lastName: "Sample", fields: {}, coupon: c.couponCode ?? SAMPLE_COUPON, couponExpires: await endsOf(c), product: SAMPLE_PRODUCT, order: SAMPLE_ORDER, account: SAMPLE_ACCOUNT };
      const show = async (v: typeof c) => {
        const html = applyMerge((await campaignHtml(v)).replace(/\{\{\s*unsubscribe_url\s*\}\}/g, "#"), sample, "html");
        return { subject: applyMerge(v.subject, sample, "none"), html, text: htmlToText(html) };
      };
      return { ...(await show(c)), ...(c.abTest && c.channel === "email" ? { version_b: await show(versionB(c)) } : {}) };
    },
  }),
  tool({
    name: "get_campaign_report",
    title: "Campaign report",
    description: "Numbers for a campaign, the links people clicked, and the recipients with one outcome (50 per page).",
    access: "read",
    input: { id: idArg("campaign"), outcome: z.enum(OUTCOMES).optional().describe("Which recipients to list. Default: all."), page: pageArg },
    summary: (a) => `campaign ${a.id}${a.outcome ? `, ${a.outcome}` : ""}`,
    async run(a) {
      const c = await mustGetCampaign(a.id);
      const [numbers, links, recipients, steps, held] = await Promise.all([campaignStats(c.id), linkStats(c.id), listRecipients(c.id, a.outcome ?? "all", a.page ?? 1, PAGE_SIZE), funnel({ campaignId: c.id }), campaignHoldout(c.id)]);
      return {
        campaign: { id: c.id, name: c.name, status: c.status },
        numbers,
        people_who_ordered_after_a_click: steps.ordered,
        // People who got nothing, to compare with: what both groups spent in the 14 days after the start.
        holdout: held && {
          got: { people: held.got.people, ordered: held.got.buyers, spent: held.got.revenueCents / 100 },
          held_back: { people: held.held.people, ordered: held.held.buyers, spent: held.held.revenueCents / 100 },
          extra_sales: held.verdict === "real" ? held.extraCents / 100 : null,
          verdict: { early: "Too early to say.", chance: "No proof of a difference: what there is could be luck.", real: "The difference is larger than luck explains." }[held.verdict],
        },
        links,
        recipients: {
          total: recipients.total,
          page: a.page ?? 1,
          page_size: PAGE_SIZE,
          rows: recipients.rows.map((r) => ({ email: hiddenPart(r.email) ? null : r.email, contact_id: r.contactId, status: r.status, sent_at: iso(r.sentAt), opened: r.opened, clicked: r.clicked })),
        },
      };
    },
  }),
  tool({
    name: "check_campaign",
    title: "Check a campaign before sending",
    description: "What stops an email campaign from being sent, and what is worth fixing first: the address under the email, preview text, pictures without a description, size, whether a test was sent, warm-up, and links that lead nowhere. Takes a few seconds, because it asks the linked websites.",
    access: "read",
    input: { campaign_id: idArg("campaign") },
    summary: (a) => a.campaign_id,
    async run(a) {
      const c = await mustGetCampaign(a.campaign_id);
      const [findings, broken] = await Promise.all([preflight(c), brokenLinks(c)]);
      return { can_be_sent: !findings.some((f) => f.level === "stop"), findings: findings.map((f) => ({ level: f.level === "stop" ? "must fix" : "worth a look", what: findingText(EN, f) })), broken_links: broken };
    },
  }),
  tool({
    name: "get_delivery_report",
    title: "Delivery report",
    description: "How Gmail, Outlook, Yahoo, Apple and other mail services treated the owner's emails: sent, bounced, reported as spam, opened, clicked, with warnings. Numbers only, no addresses.",
    access: "read",
    input: { days: z.union([z.literal(30), z.literal(90)]).default(30) },
    summary: (a) => `${a.days} days`,
    run: async (a) => deliveryByProvider(a.days ?? 30),
  }),
  tool({
    name: "get_shop_overview",
    title: "Shop overview",
    description: "Whether a shop is connected, and its numbers for the last 30 days: paid orders, revenue, and how much of both was credited to an email (by default an order within 5 days after a click).",
    access: "read",
    input: {},
    summary: () => "",
    async run() {
      const o = await shopOverview(30);
      if (!o.connected) return { connected: false, note: "No shop is connected. The owner connects one in Settings." };
      return {
        connected: true,
        shop: o.url,
        currency: o.currency,
        products: o.products,
        orders_copied: o.allOrders,
        last_update: iso(o.lastSyncAt),
        last_update_problem: o.lastError,
        last_30_days: { orders: o.orders, revenue: o.revenueCents / 100, orders_from_campaigns: o.fromCampaigns.orders, revenue_from_campaigns: o.fromCampaigns.revenueCents / 100 },
      };
    },
  }),
  tool({
    name: "get_sales_report",
    title: "Sales report",
    description: "Where the shop's sales came from in the last days: campaigns, flows and everything else, first orders and returning customers, then each flow and each form with what it brought. Clicks in SMS and WhatsApp are not measured, so nothing is credited to them.",
    access: "read",
    input: { days: daysArg },
    summary: (a) => `${a.days ?? 30} days`,
    async run(a) {
      const days = a.days ?? 30;
      const [s, flows, forms] = await Promise.all([sales(days), flowSales(days), formSales(days)]);
      const part = (p: Part) => ({ orders: p.orders, revenue: p.revenueCents / 100 });
      return {
        days,
        shop_connected: s.shop,
        currency: s.currency,
        all: part(s.all),
        from_campaigns: part(s.campaigns),
        from_flows: part(s.flows),
        not_from_an_email: part(s.rest),
        new_customers: part(s.fresh),
        returning_customers: part(s.returning),
        flows: flows.map((f) => ({ id: f.id, name: f.name, sent: f.sent, clicked: f.clicked, ...part(f) })),
        forms: forms.map((f) => ({ id: f.id, name: f.name, signups: f.signups, ...part(f) })),
      };
    },
  }),
  tool({
    name: "get_product_report",
    title: "Product report",
    description: "What sold in the last days (pieces, orders, revenue, how many of a year's buyers bought it again), which products the same people buy, and what people spend in the 90 days after a first order with a product. Revenue is null when the shop does not say what each line cost.",
    access: "read",
    input: { days: daysArg },
    summary: (a) => `${a.days ?? 30} days`,
    async run(a) {
      const days = a.days ?? 30;
      const [{ currency }, rows, pairs, first] = await Promise.all([paidIn(), productSales(days, 50), boughtTogether(20), firstPurchases(20)]);
      return {
        days,
        currency,
        products: rows.map((p) => ({ product_id: p.product, name: p.name, pieces: p.pieces, orders: p.orders, revenue: p.revenueCents === null ? null : p.revenueCents / 100, buyers_in_a_year: p.buyers, bought_again: p.again })),
        bought_by_the_same_people: pairs.map((p) => ({ product: p.one, other: p.other, people: p.people })),
        first_purchases: {
          everyone: { people: first.people, average_spent_in_90_days: first.averageCents / 100 },
          by_first_product: first.products.map((p) => ({ product_id: p.product, name: p.name, people: p.people, ordered_again: p.again, average_spent_in_90_days: p.averageCents / 100 })),
        },
      };
    },
  }),
  tool({
    name: "get_customer_value",
    title: "Customer value",
    description: "What a customer is worth: the average spent so far, and for each of the last 8 quarters what its new customers spent within 30, 90, 180 and 365 days of their first order. Null until everyone of that quarter has been a customer that long.",
    access: "read",
    input: {},
    summary: () => "",
    async run() {
      const v = await customerValue();
      return {
        currency: v.currency,
        customers: v.people,
        average_spent: v.averageCents / 100,
        orders_each: Math.round(v.ordersEach * 100) / 100,
        average_order: v.orderCents / 100,
        by_quarter_of_first_order: v.quarters.map((q) => ({ quarter: q.quarter, new_customers: q.people, first_order: q.firstCents / 100, ...Object.fromEntries(WINDOWS.map((d, i) => [`within_${d}_days`, q.after[i] === null ? null : q.after[i]! / 100])) })),
      };
    },
  }),
  tool({
    name: "list_products",
    title: "List products",
    description: "Products copied from the shop, by name. The id is what the \"bought\" filter condition takes. 50 per page.",
    access: "read",
    input: { query: z.string().max(200).optional().describe("Text to look for in the product name or SKU."), page: pageArg },
    summary: (a) => [a.query ? `query "${a.query}"` : "", a.page ? `page ${a.page}` : ""].filter(Boolean).join(", "),
    async run(a) {
      const q = a.query?.trim();
      const where = q ? or(ilike(products.name, `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`), ilike(products.sku, `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`)) : undefined;
      const [{ n }] = await db.select({ n: count() }).from(products).where(where);
      const rows = await db.select().from(products).where(where).orderBy(products.name).limit(PAGE_SIZE).offset(((a.page ?? 1) - 1) * PAGE_SIZE);
      return { total: n, page: a.page ?? 1, page_size: PAGE_SIZE, products: rows.map((p) => ({ id: p.externalId, name: p.name, sku: p.sku, price: p.priceCents === null ? null : p.priceCents / 100, url: p.url, status: p.status })) };
    },
  }),
  tool({
    name: "list_orders",
    title: "List orders",
    description: "Orders copied from the shop, newest first, for one contact or for everyone. Only orders marked \"counts\" (paid) are part of sums and filters. Buyers who are not contacts are shown without an address. 50 per page.",
    access: "read",
    input: { contact_id: idArg("contact").optional(), page: pageArg },
    summary: (a) => [a.contact_id ? `contact ${a.contact_id}` : "", a.page ? `page ${a.page}` : ""].filter(Boolean).join(", "),
    async run(a) {
      const where = a.contact_id ? eq(orders.contactId, a.contact_id) : undefined;
      const [{ n }] = await db.select({ n: count() }).from(orders).where(where);
      const rows = await db.select().from(orders).where(where).orderBy(desc(orders.placedAt)).limit(PAGE_SIZE).offset(((a.page ?? 1) - 1) * PAGE_SIZE);
      return {
        total: n,
        page: a.page ?? 1,
        page_size: PAGE_SIZE,
        orders: rows.map((o) => ({
          number: o.number,
          placed: o.placedAt.toISOString(),
          status: o.status,
          counts: (COUNTED as readonly string[]).includes(o.status),
          total: o.totalCents / 100,
          currency: o.currency,
          contact_id: o.contactId,
          campaign_id: o.campaignId,
          items: o.items.map((i) => ({ product_id: i.productId, name: i.name, quantity: i.quantity, total: i.totalCents === undefined ? null : i.totalCents / 100 })),
        })),
      };
    },
  }),
  tool({
    name: "list_flows",
    title: "List flows",
    description: "Flows send by themselves when something happens (someone subscribes, gets a tag, orders, or has not ordered for a while). Shows each flow's trigger, state and how many people are in it. Build one with create_flow and update_flow; only the owner can turn a flow on.",
    access: "read",
    input: {},
    summary: () => "",
    async run() {
      return { flows: (await listFlows()).map((f) => ({ id: f.id, name: f.name, status: f.status, trigger: describeTrigger(f.trigger), about_an_order: f.transactional, steps: f.steps.length, entered: f.entered, waiting: f.waiting, finished: f.done, left_early: f.left })) };
    },
  }),
  tool({
    name: "get_flow",
    title: "Get a flow",
    description: "One flow with its rules and its steps in order, with how many people came to each step, how many wait there now, and what its emails brought. An email step names the campaign that holds its content; read it with get_campaign or preview_campaign.",
    access: "read",
    input: { id: idArg("flow") },
    summary: (a) => `flow ${a.id}`,
    async run(a) {
      const f = await getFlow(a.id);
      if (!f) throw new ToolError("No flow with that id.");
      return {
        id: f.id,
        name: f.name,
        status: f.status,
        trigger: describeTrigger(f.trigger),
        about_an_order: f.transactional,
        rules: rulesOut(f.rules),
        steps: withNumbers(f.steps.map(readStepOut), await flowStepStats(f.id)),
      };
    },
  }),
  tool({
    name: "list_flow_options",
    title: "What flow steps can point to",
    description: "Ids for the steps of a flow: people of the team (notify), webhook addresses (webhook) and topics (change, topic_stop). Only the owner adds addresses, in Settings; of each you see the host.",
    access: "read",
    input: {},
    summary: () => "",
    async run() {
      const [members, addresses, topics] = await Promise.all([listMembers(), listEndpoints(), listTopics()]);
      return {
        team: members.map((x) => ({ id: x.id, name: x.name, role: x.role })),
        webhook_addresses: addresses.map((x) => ({ id: x.id, host: new URL(x.url).host, active: x.status === "active" })),
        topics: topics.map((x) => ({ id: x.id, name: x.name })),
      };
    },
  }),
  tool({
    name: "list_flow_people",
    title: "Who waits at a step",
    description: "People who wait at one step of a flow now, those who go on first on top. At most 100.",
    access: "read",
    input: { id: idArg("flow"), step_id: z.string().max(60).describe("From get_flow.") },
    summary: (a) => `flow ${a.id}, step ${a.step_id}`,
    async run(a) {
      if (!(await getFlow(a.id))) throw new ToolError("No flow with that id.");
      return { people: (await flowPeople(a.id, a.step_id)).map((p) => ({ contact_id: p.contactId, email: p.email, entered: p.enteredAt.toISOString(), goes_on: p.nextAt.toISOString() })) };
    },
  }),
];

/** Puts a step's numbers next to it, in branches too. */
function withNumbers(steps: Record<string, unknown>[], stats: Record<string, StepStat>): Record<string, unknown>[] {
  return steps.map((s) => {
    const n = stats[s.id as string];
    if (!n) return s;
    const split = s.type === "split" ? { yes: withNumbers(s.yes as Record<string, unknown>[], stats), no: withNumbers(s.no as Record<string, unknown>[], stats), took_yes: n.yes, took_no: n.no } : {};
    return {
      ...s,
      ...split,
      came: n.came,
      waiting: n.waiting,
      ...(s.type === "email" ? { sent: n.sent, opened: n.opened, clicked: n.clicked, orders: n.orders, revenue: n.revenueCents / 100 } : {}),
      ...(n.test ? { test_so_far: { since: n.test.since, winner: n.test.winner ?? null, yes: n.test.counts.yes, no: n.test.counts.no } } : {}),
    };
  });
}
