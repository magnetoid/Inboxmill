import { m } from "@/lib/i18n/translate";
import { customerLocale, customerT } from "@/lib/i18n/server";
import type { Locale } from "@/lib/i18n/locales";
import { baseUrl } from "@/lib/workspace/context";
import { isNull, and, desc, eq, getTableColumns, inArray } from "drizzle-orm";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { db } from "@/db";
import { campaigns, flows, testSends, type FeedPost } from "@/db/schema";
import { parseFilter } from "@/lib/contacts/filter";
import { parseBlocks, type Block } from "@/lib/email/blocks";
import { getBrand } from "@/lib/email/brand";
import { themeSchema, type ThemePatch } from "@/lib/email/theme";
import { htmlToText, renderBlocks } from "@/lib/email/render";
import { prepareForRecipient } from "@/lib/email/tracking";
import { getActiveProvider, type SendResult } from "@/lib/providers";
import { normalizeEmail } from "@/lib/contacts/service";
import { topicExists } from "@/lib/contacts/topics";
import { isChannel, type Channel } from "./audience";
import { normalizePhone } from "@/lib/channels/consent";
import { quietZone, textCredentials } from "@/lib/channels/settings";
import { sendText } from "@/lib/channels/twilio";
import { applyMerge, couponEnds, escapeHtml, SAMPLE_ACCOUNT, SAMPLE_COUPON, SAMPLE_PRODUCT, sampleEnds } from "@/lib/email/merge";
import { SAMPLE_ORDER } from "@/lib/email/order";
import { withReviews } from "@/lib/reviews/email";
import { feedsIn, NO_POSTS, readFeed, withPosts } from "@/lib/email/feed";
import { isPersonal, sampleBlocks, sharedBlocks } from "@/lib/email/personal";
import { productFinder } from "@/lib/shop/personal";
import { HOLDOUT_INVALID, isHoldout } from "./holdout";
import { SEND_TIMES } from "./timing-types";

export type CampaignStatus = (typeof campaigns.$inferSelect)["status"];
export type Campaign = Omit<typeof campaigns.$inferSelect, "blocks" | "styles"> & { blocks: Block[]; styles: ThemePatch | null };
type Patch = Partial<Pick<Campaign, "name" | "subject" | "previewText" | "mode" | "blocks" | "html" | "filter" | "topicId" | "text" | "abTest" | "coupon" | "sendTime" | "sendHour" | "ignoreLimit" | "holdoutPercent">> & { styles?: ThemePatch | null };
export const SCHEDULED_NO_COUPON = m("This campaign is scheduled without a discount code. Cancel the schedule, add the code, and schedule it again: the code is made then.");
export const COUPON_INVALID = m("The discount code settings are not valid: up to 100% off, valid 1 to 365 days.");
export const COUPON_MADE = m("The discount code was already made in your shop, so it stays as it is. Make a copy of the email to use another one.");
const couponSchema = z.object({ type: z.enum(["percent", "fixed"]), amount: z.number().positive().max(100_000), days: z.number().int().min(1).max(365), each: z.literal(true).optional() }).strict().refine((c) => c.type !== "percent" || c.amount <= 100);

const abTestSchema = z
  .object({
    subjectB: z.string().max(300),
    previewTextB: z.string().max(300).default(""),
    testPercent: z.number().int().min(10).max(50),
    waitHours: z.number().int().min(1).max(48),
    metric: z.enum(["opens", "clicks"]),
    blocksB: z.array(z.unknown()).nullish(),
  })
  .strict();
/** At least this many people, or the test proves nothing. */
export const AB_MIN_RECIPIENTS = 20;

export const ALREADY_SENT = m("This campaign has already been sent and cannot be changed.");
export const FLOW_EMAIL = m("This email belongs to a flow. It is sent by the flow.");
export const FLOW_EMAIL_OWNER_ONLY = m("This email belongs to a flow. Only the owner can change it, in Flows.");
export const FLOW_TIMING = m("A flow decides when its emails go out.");
export const TEXT_TIMING = m("Only an email campaign can go out at each person's own time.");
export const DRAFT_ONLY = m("Only a draft can be changed.");
export const NO_PROVIDER = m("Connect a mail provider in Settings first.");
const EDITABLE: CampaignStatus[] = ["draft", "scheduled"];

const starter = (): Block[] => [{ id: crypto.randomUUID().slice(0, 8), type: "text", text: "Hi {{first_name|there}},\n\nWrite your message here." }];
export const toCampaign = (row: typeof campaigns.$inferSelect): Campaign => ({ ...row, blocks: row.blocks as Block[], styles: row.styles as ThemePatch | null });

/** Said to anyone, agent or owner, who tries to change a campaign that waits for approval. */
export const WAITING = m("This campaign waits for the owner's approval and cannot be changed. Withdraw the request first.");

export async function getCampaign(id: string): Promise<Campaign | null> {
  const [row] = await db.select().from(campaigns).where(eq(campaigns.id, id));
  return row ? toCampaign(row) : null;
}

async function mustGet(id: string) {
  const c = await getCampaign(id);
  if (!c) throw new Error(m("This campaign no longer exists."));
  return c;
}

export async function createCampaign(name: string, channel: Channel = "email"): Promise<Campaign> {
  if (!isChannel(channel)) throw new Error(m("Choose email, SMS or WhatsApp."));
  const [row] = await db
    .insert(campaigns)
    .values({ name: name.trim().slice(0, 200) || "Untitled campaign", blocks: starter(), channel })
    .returning();
  return toCampaign(row);
}

/**
 * `allowed` is which states may be edited. The owner may correct a scheduled campaign; an agent passes
 * ["draft"], so nothing it writes can reach a campaign the owner has already approved or scheduled.
 */
export async function updateCampaign(id: string, patch: Patch, opts: { allowed?: CampaignStatus[]; byAgent?: boolean } = {}): Promise<Campaign> {
  const allowed = opts.allowed ?? EDITABLE;
  const c = await mustGet(id);
  // A flow sends without anyone pressing Send, so what it sends is the owner's alone to write.
  if (c.status === "awaiting_approval") throw new Error(WAITING);
  if (!EDITABLE.includes(c.status)) throw new Error(ALREADY_SENT);
  if (!allowed.includes(c.status)) throw new Error(DRAFT_ONLY);
  const set: Partial<typeof campaigns.$inferInsert> = {};
  if (patch.name !== undefined) set.name = patch.name.trim().slice(0, 200) || "Untitled campaign";
  if (patch.subject !== undefined) set.subject = patch.subject.slice(0, 300);
  if (patch.previewText !== undefined) set.previewText = patch.previewText.slice(0, 300);
  if (patch.mode !== undefined) set.mode = patch.mode === "html" ? "html" : "blocks";
  if (patch.blocks !== undefined) set.blocks = parseBlocks(patch.blocks);
  if (patch.styles !== undefined) set.styles = patch.styles === null ? null : themeSchema.parse(patch.styles);
  if (patch.html !== undefined) set.html = patch.html.slice(0, 1_000_000);
  if (patch.filter !== undefined) set.filter = patch.filter === null ? null : parseFilter(patch.filter);
  // A flow sends one person at a time: there is no group to test and no list to leave a topic out of.
  if (c.flowId && patch.abTest) throw new Error(m("A flow email cannot have an A/B test."));
  if (c.flowId && patch.topicId) throw new Error(m("A flow email cannot have a topic."));
  if (patch.text !== undefined) set.text = patch.text.slice(0, 1600);
  if (patch.abTest !== undefined) {
    if (patch.abTest === null) set.abTest = null;
    else {
      const t = abTestSchema.safeParse(patch.abTest);
      if (!t.success) throw new Error(m("The A/B test settings are not valid: test 10 to 50% of people and wait 1 to 48 hours."));
      const { blocksB, ...rest } = t.data;
      set.abTest = blocksB ? { ...rest, blocksB: parseBlocks(blocksB) } : rest;
    }
  }
  if (patch.coupon !== undefined) {
    const next = patch.coupon === null ? null : couponSchema.safeParse(patch.coupon);
    if (next && !next.success) throw new Error(COUPON_INVALID);
    const value = next ? next.data : null;
    // A made code is already in the shop and maybe in people's inboxes: it does not change under them.
    const same = !!value && !!c.coupon && value.type === c.coupon.type && value.amount === c.coupon.amount && value.days === c.coupon.days && !!value.each === !!c.coupon.each;
    if (c.couponCode && !same) throw new Error(COUPON_MADE);
    set.coupon = value;
  }
  if (patch.sendTime !== undefined) {
    if (!(SEND_TIMES as readonly string[]).includes(patch.sendTime)) throw new Error(m("Choose when people get this campaign."));
    if (c.flowId && patch.sendTime !== "once") throw new Error(FLOW_TIMING);
    if (c.channel !== "email" && patch.sendTime !== "once") throw new Error(TEXT_TIMING);
    set.sendTime = patch.sendTime;
  }
  if (patch.sendHour !== undefined) {
    if (!Number.isInteger(patch.sendHour) || patch.sendHour < 0 || patch.sendHour > 23) throw new Error(m("Choose an hour between 0 and 23."));
    set.sendHour = patch.sendHour;
  }
  if (patch.ignoreLimit !== undefined) set.ignoreLimit = !!patch.ignoreLimit;
  if (patch.holdoutPercent !== undefined) {
    if (!isHoldout(patch.holdoutPercent)) throw new Error(HOLDOUT_INVALID);
    if (c.flowId && patch.holdoutPercent) throw new Error(m("Hold people back in the flow, not in one of its emails."));
    set.holdoutPercent = patch.holdoutPercent;
  }
  if (patch.topicId !== undefined) {
    if (patch.topicId !== null && !(await topicExists(patch.topicId))) throw new Error(m("That topic no longer exists."));
    set.topicId = patch.topicId;
  }
  if (!Object.keys(set).length) return c;
  // A code is made when the campaign is scheduled. One scheduled without a code would go out with an empty {{coupon}}.
  if (c.status === "scheduled" && !c.couponCode) {
    const m = { ...c, ...set } as typeof c;
    // People's own codes are made while it is sent. Going from that to a shared code, or to none, would leave a code nobody made.
    if (!!c.coupon?.each !== !!m.coupon?.each) throw new Error(SCHEDULED_NO_COUPON);
    const words = [m.subject, m.previewText ?? "", m.text, m.html, JSON.stringify(m.blocks), m.abTest?.subjectB ?? "", m.abTest?.previewTextB ?? "", JSON.stringify(m.abTest?.blocksB ?? "")].join(" ");
    if (!m.coupon?.each && (m.coupon || /\{\{\s*coupon\b|"type":"coupon"|"ends":"coupon"/.test(words))) throw new Error(SCHEDULED_NO_COUPON);
  }
  // A scheduled email goes out as it looks now, so the blog posts of a block put in since are read before anything is saved.
  if (c.status === "scheduled" && (set.blocks || set.abTest || set.mode)) {
    const read = await postsOf(toCampaign({ ...c, ...set } as typeof campaigns.$inferSelect));
    if ("error" in read) throw new Error(read.error);
    if (read.posts) set.posts = read.posts;
  }
  // The status is checked again in the update itself, so an edit cannot slip in beside a send request, nor a blog that was not read beside a schedule.
  const now = set.blocks ? [c.status] : allowed;
  const row = await db.transaction(async (tx) => {
    const [before] = await tx.select({ filter: campaigns.filter, topicId: campaigns.topicId }).from(campaigns).where(eq(campaigns.id, id)).for("update");
    const [saved] = await tx.update(campaigns).set(set).where(and(eq(campaigns.id, id), inArray(campaigns.status, now))).returning();
    if (saved?.status === "scheduled" && saved.recipientsFixedAt && !isDeepStrictEqual(before, { filter: saved.filter, topicId: saved.topicId })) {
      // send.ts needs this file while it loads, so it is loaded only here.
      const { listAgain } = await import("./send");
      await listAgain(tx, toCampaign(saved));
    }
    return saved;
  });
  if (!row) throw new Error(allowed.includes("scheduled") ? WAITING : DRAFT_ONLY);
  return toCampaign(row);
}

/** The blog posts a campaign shows: those kept already, unless it is a draft, and the newest of any other blog. Null without blogs. */
async function postsOf(c: Campaign): Promise<{ posts: Record<string, FeedPost[]> | null } | { error: string }> {
  const feeds = c.mode === "blocks" && c.channel === "email" ? feedsIn([...c.blocks, ...(blocksOfB(c) ?? [])]) : [];
  if (!feeds.length) return { posts: null };
  const had = c.status === "draft" ? {} : (c.posts ?? {});
  const posts: Record<string, FeedPost[]> = {};
  for (const feed of feeds) {
    if (had[feed]) posts[feed] = had[feed];
    else {
      const r = await readFeed(feed);
      if (!r.ok) return { error: NO_POSTS };
      posts[feed] = r.posts;
    }
  }
  return { posts };
}

/** Keeps the blog posts a campaign shows, so what was seen is what goes out. Says why not when a blog cannot be read. */
export async function keepPosts(c: Campaign): Promise<{ campaign: Campaign; error?: string }> {
  const read = await postsOf(c);
  if ("error" in read) return { campaign: c, error: read.error };
  const posts = read.posts;
  if (!posts) return { campaign: c };
  const [row] = await db.update(campaigns).set({ posts }).where(and(eq(campaigns.id, c.id), eq(campaigns.status, c.status))).returning();
  return { campaign: row ? toCampaign(row) : { ...c, posts } };
}

export async function duplicateCampaign(id: string): Promise<Campaign> {
  const c = await mustGet(id);
  const [row] = await db
    .insert(campaigns)
    .values({ name: `${c.name} (copy)`.slice(0, 200), subject: c.subject, previewText: c.previewText, mode: c.mode, blocks: c.blocks, html: c.html, styles: c.styles, filter: c.filter, topicId: c.topicId, channel: c.channel, text: c.text, abTest: c.abTest, coupon: c.coupon, sendTime: c.sendTime, sendHour: c.sendHour, ignoreLimit: c.ignoreLimit, resendOf: c.resendOf, holdoutPercent: c.holdoutPercent })
    .returning();
  return toCampaign(row);
}

export const RESEND_ONLY_SENT = m("Only an email campaign that has been sent can go again to people who did not open it.");
/** A new draft of a sent campaign, for the people who got it and did not open it. It copies what they got: the winner of an A/B test. */
export async function resendDraft(id: string): Promise<Campaign> {
  const c = await mustGet(id);
  if (c.status !== "sent" || c.flowId || c.channel !== "email") throw new Error(RESEND_ONLY_SENT);
  const b = c.abWinner === "b" ? c.abTest : null;
  // The blog posts they got, not newer ones.
  const got = c.mode === "blocks" && b?.blocksB ? (b.blocksB as Block[]) : c.blocks;
  const blocks = await withPosts(got, c).catch(() => got);
  const [row] = await db
    .insert(campaigns)
    .values({
      name: `${c.name} (again)`.slice(0, 200),
      subject: b?.subjectB || c.subject,
      previewText: b?.previewTextB?.trim() ? b.previewTextB : c.previewText,
      mode: c.mode,
      blocks,
      html: c.html,
      styles: c.styles,
      topicId: c.topicId,
      coupon: c.coupon,
      resendOf: c.id,
    })
    .returning();
  return toCampaign(row);
}

/** What B shows, when the test is of the whole email. */
export const blocksOfB = (c: Pick<Campaign, "mode" | "abTest" | "channel">): Block[] | null => (c.channel === "email" && c.mode === "blocks" && c.abTest?.blocksB ? (c.abTest.blocksB as Block[]) : null);

export async function deleteCampaign(id: string): Promise<void> {
  const c = await mustGet(id);
  if (c.status === "awaiting_approval") throw new Error(WAITING);
  if (c.flowId) throw new Error(m("This email belongs to a flow. Remove its step in the flow instead."));
  if (c.status !== "draft") throw new Error(m("Only drafts can be deleted."));
  await db.delete(campaigns).where(eq(campaigns.id, id));
}

export async function listCampaigns(status?: CampaignStatus | CampaignStatus[]): Promise<Campaign[]> {
  // Emails that belong to a flow are not campaigns the owner sends; they show under Flows.
  const rows = await db
    .select()
    .from(campaigns)
    .where(and(isNull(campaigns.flowId), status ? inArray(campaigns.status, Array.isArray(status) ? status : [status]) : undefined))
    .orderBy(desc(campaigns.createdAt));
  return rows.map(toCampaign);
}

/** A campaign without the email itself, which can be long. */
export type CampaignRow = Omit<Campaign, "html" | "blocks" | "posts" | "styles">;

/** One page of the list, newest first. Asked for a page that is not there, it gives the nearest one. */
export async function listCampaignPage(status?: CampaignStatus[], page = 1, pageSize = 50): Promise<{ rows: CampaignRow[]; total: number; page: number; pages: number }> {
  const where = and(isNull(campaigns.flowId), status ? inArray(campaigns.status, status) : undefined);
  const total = await db.$count(campaigns, where);
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const at = Math.min(pages, Math.max(1, Math.floor(page) || 1));
  const { html: _html, blocks: _blocks, posts: _posts, styles: _styles, ...columns } = getTableColumns(campaigns);
  const rows = await db.select(columns).from(campaigns).where(where).orderBy(desc(campaigns.createdAt), desc(campaigns.id)).limit(pageSize).offset((at - 1) * pageSize);
  return { rows, total, page: at, pages };
}

const plain = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
/** Pasted HTML gets the business name and address under it, unless it says them already. */
function withFooter(html: string, footer: string): string {
  if (!footer.trim() || plain(htmlToText(html)).includes(plain(footer))) return html;
  const add = `<p style="font-family:Helvetica,Arial,sans-serif;font-size:12px;line-height:18px;color:#6b7689;text-align:center;margin:16px 0">${footer.trim().split("\n").map((l) => escapeHtml(l.trim())).join("<br>")}</p>`;
  const i = html.search(/<\/body>/i);
  return i === -1 ? html + add : html.slice(0, i) + add + html.slice(i);
}

/**
 * The campaign's HTML before personal fields and tracking are added. Blocks that differ per person show samples;
 * `blocks: "shared"` leaves them out, and `blocks` as a list is what one person gets.
 */
/** `locale`: the customer language, read once by a caller that renders many emails. */
export async function campaignHtml(c: Pick<Campaign, "mode" | "html" | "blocks" | "previewText"> & Partial<Pick<Campaign, "status" | "posts" | "flowId">> & { styles?: ThemePatch | null }, opts: { blocks?: Block[] | "shared"; locale?: Locale } = {}): Promise<string> {
  if (c.mode === "html") return withFooter(c.html, (await getBrand()).footer);
  const locale = opts.locale ?? (await customerLocale());
  const chosen = Array.isArray(opts.blocks) ? opts.blocks : !isPersonal(c.blocks) ? c.blocks : opts.blocks === "shared" ? await sharedBlocks(c.blocks) : await sampleBlocks(c.blocks, productFinder(new Date(), locale));
  const blocks = await withReviews(await withPosts(chosen, c));
  return renderBlocks(blocks, { previewText: c.previewText, styles: c.styles, brand: await getBrand(), locale, base: await baseUrl(), zone: await quietZone() });
}

/** Sends one copy to `to` with sample personal fields, and one of each version of an A/B test. Only that it was sent is kept. */
export async function sendTest(campaignId: string, to: string): Promise<SendResult> {
  const active = await getActiveProvider();
  const c = await mustGet(campaignId);
  if (!active) return keepTest(c.id, to, null, { ok: false, permanent: true, error: NO_PROVIDER });
  const b = c.abTest?.subjectB.trim() && c.channel === "email" ? versionB(c) : null;
  const first = await keepTest(c.id, to, b ? "a" : null, await sendSample(active, c, to, b ? "Test A" : "Test"));
  return b && first.ok ? keepTest(c.id, to, "b", await sendSample(active, b, to, "Test B")) : first;
}

async function keepTest<R extends { ok: boolean; error?: string }>(campaignId: string, sentTo: string, variant: "a" | "b" | null, r: R): Promise<R> {
  await db.insert(testSends).values({ campaignId, sentTo, variant, ok: r.ok, error: r.ok ? null : (r.error ?? null) });
  return r;
}

/** The campaign as people who get B see it. */
export const versionB = (c: Campaign): Campaign => ({ ...c, subject: c.abTest?.subjectB || c.subject, previewText: c.abTest?.previewTextB || c.previewText, blocks: blocksOfB(c) ?? c.blocks });

/** When the code ends, as a test or preview shows it: the real end, else a sample. Null for a flow's shared code, which has none. */
export async function endsOf(c: Pick<Campaign, "coupon" | "couponExpiresAt" | "flowId">): Promise<string | null> {
  const [locale, zone] = [await customerLocale(), await quietZone()];
  if (c.couponExpiresAt) return couponEnds(c.couponExpiresAt, locale, zone);
  if (c.coupon && c.flowId && !c.coupon.each) return null;
  return c.coupon ? couponEnds(new Date(Date.now() + c.coupon.days * 86_400_000), locale, zone) : sampleEnds(locale, zone);
}

async function sendSample(active: NonNullable<Awaited<ReturnType<typeof getActiveProvider>>>, c: Campaign, to: string, label: string): Promise<SendResult> {
  const [flow] = c.flowId ? await db.select({ transactional: flows.transactional }).from(flows).where(eq(flows.id, c.flowId)) : [];
  const email = prepareForRecipient({
    base: await baseUrl(),
    t: await customerT(),
    html: await campaignHtml(c),
    subject: c.subject || c.name,
    contact: { email: to, firstName: "Alex", lastName: "Sample", fields: {}, coupon: c.couponCode ?? SAMPLE_COUPON, couponExpires: await endsOf(c), product: SAMPLE_PRODUCT, order: SAMPLE_ORDER, account: SAMPLE_ACCOUNT },
    transactional: flow?.transactional,
    sendId: "test",
    linkIds: new Map(),
  });
  return active.provider.send({ to, subject: `[${label}] ${email.subject}`, html: email.html, text: email.text, headers: email.headers });
}

const MAX_TEST_ADDRESSES = 5;

/** A test to up to five addresses, separated by commas, semicolons or spaces. Each one is checked before anything is sent. */
export async function sendTests(campaignId: string, raw: string): Promise<{ ok: true; to: string[] } | { ok: false; error: string }> {
  const parts = String(raw ?? "").split(/[\s,;]+/).filter(Boolean);
  if (!parts.length) return { ok: false, error: m("Enter an email address.") };
  const to: string[] = [];
  for (const p of parts) {
    const e = normalizeEmail(p);
    if (!e) return { ok: false, error: `This is not an email address: ${p.slice(0, 100)}` };
    if (!to.includes(e)) to.push(e);
  }
  if (to.length > MAX_TEST_ADDRESSES) return { ok: false, error: `Send a test to at most ${MAX_TEST_ADDRESSES} addresses at a time.` };
  for (const address of to) {
    const r = await sendTest(campaignId, address);
    if (!r.ok) return { ok: false, error: r.error };
  }
  return { ok: true, to };
}

/** A test of an SMS or WhatsApp campaign to one number the owner types, with sample personal fields. */
export async function sendTextTest(campaignId: string, raw: string): Promise<{ ok: true; to: string } | { ok: false; error: string }> {
  const c = await mustGet(campaignId);
  if (c.channel !== "sms" && c.channel !== "whatsapp") return { ok: false, error: m("This is an email campaign.") };
  const to = normalizePhone(raw);
  if (!to) return { ok: false, error: m("Enter the number with its country code, for example +353 86 123 4567.") };
  const creds = await textCredentials();
  if (!creds) return { ok: false, error: m("Connect Twilio in Settings first.") };
  if (!(c.channel === "sms" ? creds.smsFrom : creds.whatsappFrom)) return { ok: false, error: senderMissing(c.channel) };
  const body = applyMerge(c.text, { email: "alex@example.com", firstName: "Alex", lastName: "Sample", fields: {}, coupon: c.couponCode ?? SAMPLE_COUPON, couponExpires: await endsOf(c), product: SAMPLE_PRODUCT, order: SAMPLE_ORDER, account: SAMPLE_ACCOUNT }, "none");
  const r = await keepTest(c.id, to, null, await sendText(creds, c.channel, to, `[Test] ${body}`));
  return r.ok ? { ok: true, to } : { ok: false, error: r.error };
}

export const senderMissing = (channel: "sms" | "whatsapp") => (channel === "sms" ? m("Add an SMS sender number in Settings first.") : m("Add a WhatsApp sender number in Settings first."));
