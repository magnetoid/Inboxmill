import { reviewCards, reviewsIn } from "@/lib/reviews/email";
import { countCampaignRecipients } from "@/lib/campaigns/audience";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { campaigns, contacts, sends } from "@/db/schema";
import { ownerEmail } from "@/lib/team";
import { countRecipients } from "@/lib/contacts/filter";
import { COMPLAINED_LOCKED, getContact, INVALID_EMAIL, normalizeEmail, setStatus, setTags, updateContactDetails, upsertContact } from "@/lib/contacts/service";
import { FilterError, getSavedFilter, runningUses, upsertSavedFilter } from "@/lib/contacts/saved-filters";
import { ALREADY_SENT, COUPON_INVALID, COUPON_MADE, FLOW_EMAIL_OWNER_ONLY, campaignHtml, DRAFT_ONLY, createCampaign, listCampaigns, duplicateCampaign, NO_PROVIDER, FLOW_TIMING, TEXT_TIMING, RESEND_ONLY_SENT, resendDraft, sendTest, updateCampaign, WAITING } from "@/lib/campaigns/service";
import { cancelCampaign, pauseCampaign } from "@/lib/campaigns/send";
import { requestSend, withdrawRequest } from "@/lib/campaigns/approval";
import { parseBlocks, type Block } from "@/lib/email/blocks";
import { createSavedBlock, getSavedBlock } from "@/lib/email/saved-blocks";
import { copyBlock } from "@/lib/email/tree";
import { personalFields } from "@/lib/email/merge";
import { campaignWords } from "@/lib/campaigns/approval";
import { fingerprint } from "@/lib/approvals";
import { idArg, tool, ToolError } from "./tool";
import { campaignOut, contactOut, filterArg, mustGetCampaign, namedFilter, withNames } from "./tools-read";
import { normalizePhone, setChannelConsent, setPhone, stoppedChannels, TEXTS_STOPPED, type TextChannel } from "@/lib/channels/consent";
import { countLimited, sendingRules } from "@/lib/campaigns/timing";
import { noteAgentChange } from "@/lib/flows/service";

/** Messages the app's own functions raise that are written for people, so an agent may see them as they are. */
const PLAIN = new Set([FLOW_EMAIL_OWNER_ONLY, INVALID_EMAIL, COMPLAINED_LOCKED, WAITING, ALREADY_SENT, DRAFT_ONLY, NO_PROVIDER, COUPON_INVALID, COUPON_MADE, RESEND_ONLY_SENT, FLOW_TIMING, TEXT_TIMING, "This campaign no longer exists.", "Contact not found."]);
async function plain<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof Error && PLAIN.has(e.message)) throw new ToolError(e.message);
    throw e;
  }
}

const name200 = z.string().trim().min(1).max(200);
const tagsArg = z.array(z.string().trim().min(1).max(50)).max(50);
const fieldsArg = z
  .record(z.string().trim().min(1).max(100), z.string().max(1000))
  .refine((f) => Object.keys(f).length <= 50, "At most 50 fields.")
  .describe('Extra fields as text, for example { "country": "IE" }.');

const newId = () => randomUUID().slice(0, 8);
/** The shapes alone: what an answer to blocks that are not valid repeats. */
const BLOCK_SHAPES =
  'A list of blocks, top to bottom. Each is one of: { "type": "heading", "text": "...", "align": "left" | "center", "size": "s" | "m" | "l" }, { "type": "text", "text": "..." } (a text block may also hold "html", which is sent in place of "text": leave "html" out when you rewrite the text), ' +
  '{ "type": "image", "src": "https://...", "alt": "...", "href": "https://..." }, { "type": "button", "label": "...", "href": "https://...", "size": "s" | "m" | "l", "wide": true } (size and wide are optional; wide fills the width), { "type": "divider" }, ' +
  '{ "type": "spacer", "size": "s" | "m" | "l" }, { "type": "product", "name": "...", "price": "...", "image": "https://...", "href": "https://...", "label": "Shop now" }, ' +
  '{ "type": "social", "links": [{ "network": "instagram", "url": "https://..." }] }, { "type": "columns", "columns": [[blocks], [blocks]], "wide": "left" | "right" } (two or three columns, no columns inside; wide is optional and, with two columns, gives that side two thirds), ' +
  '{ "type": "products", "source": "cart" | "subject" | "for_you" | "viewed" | "wishlist" | "best_sellers" | "newest", "max": 1-9, "perRow": 1-3, "label": "Shop now" } (real products chosen for each person when the email goes out; subject is the product a flow is about; left out for someone with nothing to show), ' +
  '{ "type": "order", "pictures": true } (what they bought and the total: the order a flow is about, or their last one), ' +
  '{ "type": "ask_review", "pictures": true } (the products of that order not reviewed yet, with stars to click), ' +
  '{ "type": "reviews", "reviews": ["<id from list_reviews>"], "pictures": true } (up to 6 published reviews), ' +
  '{ "type": "coupon", "text": "..." } (the discount code, boxed), ' +
  '{ "type": "countdown", "ends": "date", "at": "2026-12-24T18:00:00Z" } or { "type": "countdown", "ends": "hours", "hours": 1-720 } (from when each person gets the email) or { "type": "countdown", "ends": "coupon" } (a picture with the time left), ' +
  '{ "type": "posts", "feed": "https://...", "max": 1-6, "pictures": true, "label": "Read more" } (newest blog posts), ' +
  '{ "type": "survey", "question": "...", "kind": "nps" (0 to 10) | "stars" (1 to 5) | "choice", "options": ["...", "..."] (2-5, for choice only), "field": "..." } (a question answered with one click; field is optional and keeps the answer in the contact field survey_<field>), ' +
  '{ "type": "saved", "saved": "<id from list_saved_blocks>" } (a copy of it). ';
const BLOCKS_HELP =
  BLOCK_SHAPES +
  'A "products" block with the source for_you, viewed, wishlist, best_sellers or newest may add "only": { "category": "...", "min": 10, "max": 50, "sale": true }: prices in the shop\'s currency, sale for what went down in price. ' +
  'Any block may add "showTo": { "name": "VIPs", "filter": {...} }, in the same filter format as elsewhere: only people matching it get the block. ' +
  'Any block may add "style": { "align", "color": "#rrggbb", "background": "#rrggbb", "pad": "s" | "m" | "l" }. Links must start with http:// or https://, or be {{product_url}} or {{product_url|https://…}}, where the address after the bar is for people without such a product. Personal fields work in text: {{first_name|there}}, {{last_name}}, {{email}} and extra fields as {{fields.country|fallback}}. {{product|your pick}} and {{product_url}} are the product a flow is about, or the first one in the cart. {{order_number}}, {{order_total}}, {{order_date}}, {{order_refund}}, {{tracking_number}}, {{carrier}} and {{tracking_url}} are about that order; {{review_url}} is the page where they review that order; {{account_url}} is their own page with orders and wish list, once the owner turned it on. A button that links only to {{tracking_url}}, {{review_url}} or {{account_url}} is left out when there is none.';

export async function readBlocks(raw: unknown, parse = parseBlocks, shapes = BLOCK_SHAPES) {
  if (!Array.isArray(raw)) throw new ToolError(`blocks must be a list. ${shapes}`);
  const name = (list: unknown[], prefix: string): unknown[] =>
    list.map((b, i) => {
      if (!b || typeof b !== "object") return b;
      const id = "id" in b ? b.id : `${prefix}${i + 1}`;
      return { ...b, id, ...("columns" in b && Array.isArray(b.columns) ? { columns: b.columns.map((c, n) => (Array.isArray(c) ? name(c, `${prefix}${i + 1}c${n + 1}b`) : c)) } : {}) };
    });
  // { "type": "saved" } becomes a copy of that saved block.
  const copies = async (list: unknown[]): Promise<unknown[]> =>
    Promise.all(
      list.map(async (b) => {
        if (!b || typeof b !== "object") return b;
        if ("type" in b && b.type === "saved") {
          const s = await getSavedBlock(String("saved" in b ? b.saved : ""));
          if (!s) throw new ToolError("No saved block with that id. See list_saved_blocks.");
          return { ...copyBlock(s.block, newId), saved: s.id };
        }
        return "columns" in b && Array.isArray(b.columns) ? { ...b, columns: await Promise.all(b.columns.map((c) => (Array.isArray(c) ? copies(c) : c))) } : b;
      }),
    );
  const withIds = name(await copies(raw), "b");
  let blocks: Block[];
  try {
    blocks = parse(withIds);
  } catch (e) {
    const where = e instanceof z.ZodError && typeof e.issues[0]?.path[0] === "number" ? ` Block ${e.issues[0].path[0] + 1} is not valid.` : "";
    const why = e instanceof Error && !(e instanceof z.ZodError) ? ` ${e.message}` : "";
    throw new ToolError(`Those blocks are not valid.${where}${why} ${shapes}`);
  }
  const shown = reviewsIn(blocks);
  if ((await reviewCards(shown)).length < shown.length) throw new ToolError("One of those reviews is not there or not published. See list_reviews with status published.");
  return blocks;
}

const LISTED = "This person is on the list of an approved campaign that is not finished. Their details cannot be changed until it is sent.";
/**
 * Once the owner has approved a list of people, an agent may not change what personal fields will say to them:
 * the owner approved the email as it would read at that moment.
 */
async function refuseIfListed(contactId: string) {
  const [hit] = await db
    .select({ id: sends.id })
    .from(sends)
    .innerJoin(campaigns, eq(campaigns.id, sends.campaignId))
    .where(and(eq(sends.contactId, contactId), isNull(campaigns.flowId), inArray(campaigns.status, ["scheduled", "sending", "paused"])))
    .limit(1);
  if (hit) throw new ToolError(LISTED);
  // While the owner is looking at a request, the words its personal fields will produce must hold still too.
  for (const c of await listCampaigns(["awaiting_approval"])) {
    const w = await campaignWords(c);
    if (personalFields(w.subject, w.html).used.some((f) => f !== "email")) throw new ToolError(WAITING_FIELDS);
  }
}
const WAITING_FIELDS = "A campaign that uses personal fields waits for the owner's approval. Contact details cannot be changed until the owner decides.";

const TESTS_PER_HOUR = 10;
const tg = globalThis as unknown as { __inboxmillMcpTests?: Map<string, number[]> };
const testTimes: Map<string, number[]> = (tg.__inboxmillMcpTests ??= new Map<string, number[]>());
/** A test email lands in the owner's own inbox, so a key gets few of them. */
function allowTest(keyId: string, now = Date.now()): boolean {
  const recent = (testTimes.get(keyId) ?? []).filter((t) => now - t < 3_600_000);
  if (recent.length >= TESTS_PER_HOUR) return false;
  testTimes.set(keyId, [...recent, now]);
  return true;
}

async function mustGetContact(id: string) {
  const c = await getContact(id);
  if (!c) throw new ToolError("No contact with that id.");
  return c;
}

const channelArgs = {
  phone: z.string().trim().max(40).optional().describe("With country code, for example +353861234567. An empty text removes the number."),
  sms_consent: z.boolean().optional().describe("true only if this person agreed to get SMS on this number. false takes it back, and an agent cannot undo that."),
  whatsapp_consent: z.boolean().optional().describe("true only if this person agreed to get WhatsApp messages on this number. false takes it back, and an agent cannot undo that."),
};
type ChannelArgs = { phone?: string; sms_consent?: boolean; whatsapp_consent?: boolean };
const tookBack = (channel: TextChannel) => `This person took their agreement to ${channel === "sms" ? "SMS" : "WhatsApp messages"} back on this number, for example by replying STOP. An agent cannot turn it on again. The person can agree again on a signup form, or the owner can tick the box on the contact's page.`;
/** Refuses before anything is written: a number that is not one, consent with no number to hold it, or for a number that said STOP. */
async function checkChannels(a: ChannelArgs, currentPhone: string | null) {
  if (a.phone !== undefined && a.phone !== "" && !normalizePhone(a.phone)) throw new ToolError("Give the phone number with its country code, for example +353861234567.");
  const willHavePhone = a.phone !== undefined ? a.phone !== "" : !!currentPhone;
  if (a.sms_consent !== true && a.whatsapp_consent !== true) return;
  if (!willHavePhone) throw new ToolError("Consent for SMS or WhatsApp needs a phone number. Add phone as well.");
  const stopped = await stoppedChannels(a.phone || currentPhone!);
  if (a.sms_consent && stopped.includes("sms")) throw new ToolError(tookBack("sms"));
  if (a.whatsapp_consent && stopped.includes("whatsapp")) throw new ToolError(tookBack("whatsapp"));
}
async function applyChannels(contactId: string, a: ChannelArgs) {
  if (a.phone !== undefined) await setPhone(contactId, a.phone);
  for (const [channel, agreed] of [["sms", a.sms_consent], ["whatsapp", a.whatsapp_consent]] as const) {
    if (agreed === undefined) continue;
    // keepStop: a STOP that arrived since the check above still counts.
    const r = await setChannelConsent(contactId, channel, agreed, { keepStop: true });
    if (!r.ok) throw new ToolError(r.error === TEXTS_STOPPED ? tookBack(channel) : r.error);
  }
}

export const prepareTools = [
  tool({
    name: "add_contact",
    title: "Add a contact",
    description:
      "Adds one person, or updates name, fields and tags (tags are added) if the address exists. A new person needs consent: true, which states that they agreed to get email from this shop. " +
      "Never changes whether an existing person is subscribed. A phone number needs its country code (+353…); sms_consent and whatsapp_consent state that the person agreed to that channel on that number.",
    access: "prepare",
    input: {
      email: z.string().trim().max(320),
      first_name: z.string().trim().max(200).optional(),
      last_name: z.string().trim().max(200).optional(),
      tags: tagsArg.optional(),
      fields: fieldsArg.optional(),
      consent: z.boolean().optional().describe("true only if this person agreed to get email."),
      ...channelArgs,
    },
    summary: (a) => a.email.slice(0, 120),
    async run(a, key) {
      const email = normalizeEmail(a.email);
      if (!email) throw new ToolError(INVALID_EMAIL);
      const [existing] = await db.select({ id: contacts.id }).from(contacts).where(eq(contacts.email, email));
      if (!existing && a.consent !== true) throw new ToolError("Add consent: true to confirm this person agreed to get email.");
      if (existing) await refuseIfListed(existing.id);
      await checkChannels(a, existing ? ((await mustGetContact(existing.id)) as { phone?: string | null }).phone ?? null : null);
      const r = await plain(() =>
        upsertContact({ email, firstName: a.first_name, lastName: a.last_name, tags: a.tags, fields: a.fields, source: `Agent key: ${key.name}, consent stated`, noFlows: true }),
      );
      await applyChannels(r.contact.id, a);
      return { outcome: r.outcome, contact: contactOut(await mustGetContact(r.contact.id)) };
    },
  }),
  tool({
    name: "update_contact",
    title: "Update a contact",
    description:
      "Changes a contact's name, phone number or channel consent, or sets extra fields (fields you do not name stay as they are). Does not change the email address or email status. " +
      "A new phone number clears SMS and WhatsApp consent: state it again only if the person agreed on the new number.",
    access: "prepare",
    input: { id: idArg("contact"), first_name: z.string().trim().max(200).optional(), last_name: z.string().trim().max(200).optional(), fields: fieldsArg.optional(), ...channelArgs },
    summary: (a) => `contact ${a.id}`,
    async run(a) {
      const c = await mustGetContact(a.id);
      await refuseIfListed(c.id);
      const fields = { ...(c.fields as Record<string, string>), ...(a.fields ?? {}) };
      if (Object.keys(fields).length > 50) throw new ToolError("A contact can have at most 50 extra fields.");
      await checkChannels(a, (c as { phone?: string | null }).phone ?? null);
      await applyChannels(c.id, a);
      await updateContactDetails(c.id, { firstName: a.first_name ?? c.firstName, lastName: a.last_name ?? c.lastName, fields });
      return contactOut(await mustGetContact(c.id));
    },
  }),
  tool({
    name: "set_contact_tags",
    title: "Set a contact's tags",
    description: "Replaces all tags on a contact with this list. An empty list removes every tag.",
    access: "prepare",
    input: { id: idArg("contact"), tags: tagsArg },
    summary: (a) => `contact ${a.id}, ${a.tags.length} tags`,
    async run(a) {
      const c = await mustGetContact(a.id);
      await setTags(c.id, a.tags, { noFlows: true });
      return contactOut(await mustGetContact(c.id));
    },
  }),
  tool({
    name: "unsubscribe_contact",
    title: "Unsubscribe a contact",
    description: "Stops email to this person. This cannot be undone through an agent: only the owner can re-subscribe someone.",
    access: "prepare",
    input: { id: idArg("contact") },
    summary: (a) => `contact ${a.id}`,
    async run(a) {
      const c = await mustGetContact(a.id);
      await plain(() => setStatus(c.id, "unsubscribed"));
      return contactOut(await mustGetContact(c.id));
    },
  }),
  tool({
    name: "save_filter",
    title: "Save a filter",
    description: "Saves a filter under a name. Give id to change an existing saved filter; one that a live or paused flow or a scheduled campaign runs on cannot be changed, only copied under a new name.",
    access: "prepare",
    input: { id: idArg("saved filter").optional(), name: name200, filter: filterArg },
    summary: (a) => `"${a.name}"`,
    async run(a) {
      const filter = await namedFilter(a.filter);
      const before = a.id ? await getSavedFilter(a.id) : null;
      if (a.id && !before) throw new ToolError("No saved filter with that id.");
      // Changing it would change who gets messages the owner already said yes to.
      const running = before && fingerprint(before.filter) !== fingerprint(filter) ? await runningUses(before.id) : [];
      if (running.length) throw new ToolError(`This filter decides who gets ${running.map((n) => `"${n}"`).join(", ")}, which the owner already turned on or scheduled. Save yours as a new filter (leave out id) and let the owner choose it.`);
      let id: string;
      try {
        id = await upsertSavedFilter({ id: a.id, name: a.name, filter });
      } catch (e) {
        throw e instanceof FilterError ? new ToolError(e.message) : e;
      }
      return { id, name: a.name, filter, people: await countRecipients(filter) };
    },
  }),
  tool({
    name: "prepare_saved_block",
    title: "Save a block",
    description: "Adds a block to the owner's saved blocks, to use in many emails. You can add new ones only: changing one would change every draft that uses it, so the owner does that. block is one block in the same format as in update_campaign. " + BLOCK_SHAPES,
    access: "prepare",
    input: { name: name200, block: z.unknown() },
    summary: (a) => `saved block "${a.name}"`,
    async run(a) {
      const [block] = await withNames(await readBlocks([a.block]));
      const made = await createSavedBlock(a.name, block);
      return { id: made.id, name: made.name, block: made.block };
    },
  }),
  tool({
    name: "create_campaign",
    title: "Create a campaign",
    description:
      "Makes a new draft. channel is email (the default), sms or whatsapp; a text campaign goes only to people with a phone number who agreed to that channel, and its message is set with update_campaign's text. Fill it in with update_campaign. Nothing is sent.",
    access: "prepare",
    input: { name: name200, channel: z.enum(["email", "sms", "whatsapp"]).optional() },
    summary: (a) => `"${a.name}"${a.channel && a.channel !== "email" ? ` (${a.channel})` : ""}`,
    run: async (a) => campaignOut(await createCampaign(a.name, a.channel ?? "email")),
  }),
  tool({
    name: "update_campaign",
    title: "Update a draft campaign",
    description:
      "Changes a draft, or the email of a flow that is not live: name, subject, preview text, content and audience. Content is either blocks (mode \"blocks\") or your own HTML (mode \"html\", which must contain {{unsubscribe_url}}). " +
      "filter: null means everyone subscribed. text is the message of an SMS or WhatsApp campaign (at most 1,600 characters, personal fields allowed). topic_id (from list_topics) leaves out people who said no to that topic; null removes it. " +
      "ab_test tests a second subject line: test_percent (10-50) of people get A or B, and after wait_hours (1-48) the rest get the one with more opens or clicks; blocks_b gives B its own content in the same format as blocks (left out, it stays as it is); null turns it off. " +
      "send_time is once (everyone at the same moment), zone (at send_hour where each person lives) or habit (at the hour each person usually opens); an A/B test needs once. ignore_message_limit sends also to people the owner's message limit would skip: the owner sees it when approving. " +
      "coupon adds a discount code that {{coupon}} shows: type \"percent\" or \"fixed\", amount, days valid; with each: true every person gets a code of their own, made as their email goes out and valid for that many days from then, and {{coupon_expires}} shows when it ends. Otherwise the code is made in the WooCommerce or Shopify shop only when the owner starts or approves the sending; null removes it. Only what you pass is changed. A campaign that is waiting for approval, sending or sent cannot be changed.",
    access: "prepare",
    input: {
      id: idArg("campaign"),
      name: name200.optional(),
      subject: z.string().max(300).optional(),
      preview_text: z.string().max(300).optional(),
      mode: z.enum(["blocks", "html"]).optional(),
      blocks: z.unknown().optional().describe(BLOCKS_HELP),
      html: z.string().max(500_000).optional(),
      filter: filterArg.nullable().optional(),
      text: z.string().max(1600).optional(),
      topic_id: z.string().uuid().nullable().optional(),
      ab_test: z
        .object({
          subject_b: z.string().max(300),
          preview_text_b: z.string().max(300).optional(),
          test_percent: z.number().int().min(10).max(50).optional(),
          wait_hours: z.number().int().min(1).max(48).optional(),
          metric: z.enum(["opens", "clicks"]).optional(),
          blocks_b: z.unknown().optional(),
        })
        .nullable()
        .optional(),
      coupon: z.object({ type: z.enum(["percent", "fixed"]), amount: z.number().positive().max(100_000), days: z.number().int().min(1).max(365), each: z.literal(true).optional() }).nullable().optional(),
      send_time: z.enum(["once", "zone", "habit"]).optional(),
      send_hour: z.number().int().min(0).max(23).optional(),
      ignore_message_limit: z.boolean().optional(),
    },
    summary: (a) => `campaign ${a.id}: ${Object.keys(a).filter((k) => k !== "id" && (a as Record<string, unknown>)[k] !== undefined).join(", ")}`,
    async run(a, key) {
      const current = await mustGetCampaign(a.id);
      const blocks = a.blocks === undefined ? undefined : await withNames(await readBlocks(a.blocks));
      const blocksB = a.ab_test?.blocks_b == null ? null : await withNames(await readBlocks(a.ab_test.blocks_b));
      const filter = a.filter === undefined ? undefined : a.filter === null ? null : await namedFilter(a.filter);
      const c = await plain(() => updateCampaign(
          a.id,
          {
            name: a.name,
            subject: a.subject,
            previewText: a.preview_text,
            mode: a.mode,
            blocks,
            html: a.html,
            filter,
            text: a.text,
            topicId: a.topic_id,
            coupon: a.coupon,
            sendTime: a.send_time,
            sendHour: a.send_hour,
            ignoreLimit: a.ignore_message_limit,
            abTest:
              a.ab_test === undefined
                ? undefined
                : a.ab_test === null
                  ? null
                  : { subjectB: a.ab_test.subject_b, previewTextB: a.ab_test.preview_text_b ?? "", testPercent: a.ab_test.test_percent ?? 20, waitHours: a.ab_test.wait_hours ?? 4, metric: a.ab_test.metric ?? "opens", blocksB: a.ab_test.blocks_b === undefined ? (current.abTest?.blocksB ?? null) : blocksB },
          },
          { allowed: ["draft"], byAgent: true },
        )).catch((e) => {
        if (e instanceof ToolError && e.message === DRAFT_ONLY) throw new ToolError(`${DRAFT_ONLY} Cancel the schedule first, then ask for a send again.`);
        throw e;
      });
      // An email that is a step of a flow: the owner is told an agent changed it before they turn the flow on.
      if (c.flowId) await noteAgentChange(c.flowId, key.name);
      return { ...campaignOut(c), people: await countCampaignRecipients(c) };
    },
  }),
  tool({
    name: "duplicate_campaign",
    title: "Duplicate a campaign",
    description: "Makes a new draft with the same content and audience as an existing campaign.",
    access: "prepare",
    input: { id: idArg("campaign") },
    summary: (a) => `campaign ${a.id}`,
    async run(a) {
      await mustGetCampaign(a.id);
      return campaignOut(await duplicateCampaign(a.id));
    },
  }),
  tool({
    name: "resend_to_non_openers",
    title: "Prepare a campaign again for people who did not open it",
    description: "Makes a new draft of a sent email campaign for the people who got it and did not open it. Give it another subject with update_campaign, then ask for the send. Nothing is sent.",
    access: "prepare",
    input: { id: idArg("campaign") },
    summary: (a) => `campaign ${a.id}`,
    async run(a) {
      await mustGetCampaign(a.id);
      const c = await plain(() => resendDraft(a.id));
      return { ...campaignOut(c), people: await countCampaignRecipients(c) };
    },
  }),
  tool({
    name: "send_test",
    title: "Send a test to the owner",
    description: "Sends one test copy of the campaign to the owner's own address, with sample personal fields. It cannot go to anyone else.",
    access: "prepare",
    input: { id: idArg("campaign") },
    summary: (a) => `campaign ${a.id}`,
    async run(a, key) {
      await mustGetCampaign(a.id);
      if (!allowTest(key.id)) throw new ToolError(`This key has sent ${TESTS_PER_HOUR} test emails in the last hour. Try again later.`);
      const to = await ownerEmail();
      if (!to) throw new ToolError("Inboxmill has no owner account yet.");
      const r = await sendTest(a.id, to);
      if (!r.ok) throw new ToolError(r.error === NO_PROVIDER ? NO_PROVIDER : "The mail provider did not accept the test email. The owner can check the provider in Settings.");
      return { sent: true, to: "the owner" };
    },
  }),
  tool({
    name: "request_send",
    title: "Ask the owner to send a campaign",
    description:
      "Asks the owner to send this draft, now or at send_at. Nothing is sent until the owner approves in Inboxmill, and the campaign cannot be changed while it waits. " +
      "Read the answer later with get_campaign: status scheduled, sending or sent means approved; draft with a decline_reason means declined.",
    access: "prepare",
    input: {
      id: idArg("campaign"),
      send_at: z.string().max(40).optional().describe("When to send, as an ISO date and time with a time zone, for example 2027-03-01T09:00:00Z. Leave out to send as soon as it is approved."),
      note: z.string().max(500).optional().describe("A short note for the owner: why this campaign, why now."),
    },
    summary: (a) => `campaign ${a.id}${a.send_at ? `, at ${a.send_at}` : ""}`,
    async run(a, key) {
      let at: Date | undefined;
      if (a.send_at !== undefined) {
        at = new Date(a.send_at);
        if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(a.send_at) || Number.isNaN(at.getTime()))
          throw new ToolError("send_at must be a date and time with a time zone, for example 2027-03-01T09:00:00Z.");
      }
      await mustGetCampaign(a.id);
      const r = await requestSend(a.id, { keyId: key.id, at, note: a.note });
      if (!r.ok) throw new ToolError(r.error);
      const { limitHours } = await sendingRules();
      const asked = await mustGetCampaign(a.id);
      const skipped = limitHours && !asked.ignoreLimit && asked.channel === "email" ? await countLimited(asked, limitHours) : 0;
      return { id: a.id, status: "awaiting_approval", recipients: r.recipients, skipped_by_message_limit_now: skipped, requested_send_at: at?.toISOString() ?? null, note: "The owner now approves or declines in Inboxmill. Nothing has been sent." };
    },
  }),
  tool({
    name: "withdraw_send_request",
    title: "Withdraw a send request",
    description: "Takes back a request that still waits for approval. The campaign is a draft again and can be changed.",
    access: "prepare",
    input: { id: idArg("campaign") },
    summary: (a) => `campaign ${a.id}`,
    async run(a) {
      await mustGetCampaign(a.id);
      const r = await withdrawRequest(a.id);
      if (!r.ok) throw new ToolError("This campaign is not waiting for approval.");
      return campaignOut(await mustGetCampaign(a.id));
    },
  }),
  tool({
    name: "pause_campaign",
    title: "Pause a campaign",
    description: "Pauses a campaign that is sending. Only the owner can resume it.",
    access: "prepare",
    input: { id: idArg("campaign") },
    summary: (a) => `campaign ${a.id}`,
    async run(a, key) {
      const c = await mustGetCampaign(a.id);
      if (c.status !== "sending") throw new ToolError("Only a campaign that is sending can be paused.");
      await pauseCampaign(a.id, `Paused by agent key "${key.name}".`);
      return campaignOut(await mustGetCampaign(a.id));
    },
  }),
  tool({
    name: "cancel_schedule",
    title: "Cancel a scheduled campaign",
    description: "Turns a scheduled campaign back into a draft. To send it later, ask again with request_send.",
    access: "prepare",
    input: { id: idArg("campaign") },
    summary: (a) => `campaign ${a.id}`,
    async run(a) {
      const c = await mustGetCampaign(a.id);
      if (c.status !== "scheduled") throw new ToolError("Only a scheduled campaign can be cancelled.");
      await cancelCampaign(a.id);
      return campaignOut(await mustGetCampaign(a.id));
    },
  }),
];
