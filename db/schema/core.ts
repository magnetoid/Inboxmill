import { sql } from "drizzle-orm";
import { bigint, boolean, date, doublePrecision, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

import { createdAt, id, ts } from "./columns";
import { connections } from "./connections";

export const contactStatus = pgEnum("contact_status", ["subscribed", "unsubscribed", "bounced", "complained", "pending"]);
export const formKind = pgEnum("form_kind", ["popup", "slide_in", "bar", "embedded", "stock"]);
export const formStatus = pgEnum("form_status", ["draft", "live", "paused"]);
export const siteEventKind = pgEnum("site_event_kind", ["page_view", "product_view", "form_view", "form_submit", "add_to_cart", "checkout", "remove_from_cart"]);
export const suppressionReason = pgEnum("suppression_reason", ["unsubscribed", "bounced", "complained"]);
export const providerKind = pgEnum("provider_kind", ["smtp", "ses"]);
export const campaignMode = pgEnum("campaign_mode", ["blocks", "html"]);
export const campaignStatus = pgEnum("campaign_status", ["draft", "scheduled", "sending", "paused", "sent", "cancelled", "awaiting_approval"]);
export const sendStatus = pgEnum("send_status", [
  "queued", "sending", "handing", "sent", "failed", "unconfirmed", "skipped", "bounced", "complained",
]);
export const eventKind = pgEnum("event_kind", ["open", "click", "unsubscribe", "bounce", "complaint", "auto_open"]);
export const importStatus = pgEnum("import_status", ["queued", "running", "done", "failed"]);
export const agentAccess = pgEnum("agent_access", ["read", "prepare"]);

/** Access keys for AI agents (MCP). Only the hash of a key is kept. */
export const agentKeys = pgTable("agent_keys", {
  id: id(),
  name: text("name").notNull(),
  /** First characters of the key, to tell keys apart on screen. */
  prefix: text("prefix").notNull(),
  hash: text("hash").notNull().unique(),
  access: agentAccess("access").notNull(),
  createdAt: createdAt(),
  lastUsedAt: ts("last_used_at"),
  revokedAt: ts("revoked_at"),
});

/**
 * A change to a connection (mail provider, text messages, shop) that an agent asked for.
 * Nothing changes until the owner approves it in Settings. `payload` holds the values,
 * encrypted, and is emptied once the request is decided; `summary` never holds a secret.
 */
export const connectionRequests = pgTable(
  "connection_requests",
  {
    id: id(),
    kind: text("kind").notNull(),
    summary: text("summary").notNull(),
    payload: text("payload").notNull(),
    keyId: uuid("key_id").notNull().references(() => agentKeys.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("pending"),
    /** Why it was declined. */
    reason: text("reason"),
    /** What went wrong the last time the owner tried to approve it. */
    error: text("error"),
    createdAt: createdAt(),
    decidedAt: ts("decided_at"),
  },
  (t) => [index("connection_requests_status").on(t.status, t.createdAt)],
);

export const agentActions = pgTable(
  "agent_actions",
  {
    id: id(),
    keyId: uuid("key_id").notNull().references(() => agentKeys.id, { onDelete: "cascade" }),
    tool: text("tool").notNull(),
    summary: text("summary").notNull().default(""),
    ok: boolean("ok").notNull(),
    error: text("error"),
    createdAt: createdAt(),
  },
  (t) => [index("agent_actions_created").on(t.createdAt)],
);

export const contacts = pgTable(
  "contacts",
  {
    id: id(),
    email: text("email").notNull().unique(),
    firstName: text("first_name"),
    lastName: text("last_name"),
    fields: jsonb("fields").$type<Record<string, string>>().notNull().default({}),
    status: contactStatus("status").notNull().default("subscribed"),
    statusChangedAt: ts("status_changed_at"),
    /** Where the contact came from when it was not added by the owner, for example an agent key. */
    source: text("source"),
    /** When the last "confirm your subscription" email went out, so the same address is not mailed again and again. */
    /** Full international number, for SMS and WhatsApp. */
    phone: text("phone"),
    /** Where the person's browser says they are, for example Europe/Dublin. From the site script and signup forms. */
    timeZone: text("time_zone"),
    /** When the person agreed to SMS. Empty means they did not, or took it back. */
    smsConsentAt: ts("sms_consent_at"),
    whatsappConsentAt: ts("whatsapp_consent_at"),
    /** Set when the person stopped reading (the owner's rule, lib/contacts/quiet.ts): campaigns leave them out, flows do not. Any sign of life clears it. */
    quietAt: ts("quiet_at"),
    /** Known only from an order in the shop: they never signed up and never said no. Their status is "unsubscribed" and they are not on the suppression list. */
    customerOnly: boolean("customer_only").notNull().default(false),
    /** The last visit to the owner's site among the activity already cleaned up (lib/site/events.ts). Newer visits are in site_events. */
    lastVisitAt: ts("last_visit_at"),
    confirmSentAt: ts("confirm_sent_at"),
    /** Set by a website signup that needs a confirmation email; the worker sends it and clears this. */
    confirmWantedAt: ts("confirm_wanted_at"),
    /** Part of the newest confirmation link. An older link no longer matches. */
    confirmNonce: text("confirm_nonce"),
    /** How many confirmation emails went out since the person last confirmed. */
    confirmSends: integer("confirm_sends").notNull().default(0),
    /** 0 to 100: how much the person read, visited and ordered lately (lib/contacts/engagement.ts). Counted each night; empty until then. */
    engagement: integer("engagement"),
    createdAt: createdAt(),
  },
  // Newest first, as the Audience list shows them. Nulls first is what "desc" alone means to Postgres: any other index is not used for it.
  (t) => [index("contacts_created").on(t.createdAt.desc().nullsFirst(), t.email)],
);

export const tags = pgTable("tags", { id: id(), name: text("name").notNull().unique(), createdAt: createdAt() });

export const contactTags = pgTable(
  "contact_tags",
  {
    contactId: uuid("contact_id").notNull().references(() => contacts.id, { onDelete: "cascade" }),
    tagId: uuid("tag_id").notNull().references(() => tags.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.contactId, t.tagId] })],
);

/** What a campaign is about, so people can keep some kinds of email and drop others. */
export const topics = pgTable("topics", {
  id: id(),
  name: text("name").notNull().unique(),
  description: text("description").notNull().default(""),
  position: integer("position").notNull().default(0),
  createdAt: createdAt(),
});

/** A person who said no to one topic. Everyone else subscribed gets it. */
export const topicOptouts = pgTable(
  "topic_optouts",
  {
    contactId: uuid("contact_id").notNull().references(() => contacts.id, { onDelete: "cascade" }),
    topicId: uuid("topic_id").notNull().references(() => topics.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.contactId, t.topicId] }), index("topic_optouts_topic").on(t.topicId)],
);

/** An A/B test of the subject line. A goes with the campaign's own subject. */
export type FeedPost = { id: string; title: string; url: string; summary: string; image?: string; at?: string };
/** `each`: every person gets a code of their own, valid for `days` from when their email goes out. Otherwise one code for everyone. */
export type CouponSettings = { type: "percent" | "fixed"; amount: number; days: number; each?: true };
export type AbTest = { subjectB: string; previewTextB: string; testPercent: number; waitHours: number; metric: "opens" | "clicks"; /** The whole email of B, made of blocks. Empty: B looks like A. */ blocksB?: unknown[] | null };

/** A flow sends by itself when something happens. Trigger and steps are described in lib/flows/types.ts. */
export const flows = pgTable("flows", {
  id: id(),
  name: text("name").notNull(),
  /** draft, live or paused */
  status: text("status").notNull().default("draft"),
  trigger: jsonb("trigger").$type<unknown>().notNull(),
  steps: jsonb("steps").$type<unknown[]>().notNull().default([]),
  /** Set when an agent made or changed the flow or one of its emails; cleared when the owner turns the flow on. */
  agentNote: text("agent_note"),
  /** This share of the people who enter gets nothing, always the same people, so the flow's page can show what the flow really adds. */
  holdoutPercent: integer("holdout_percent").notNull().default(0),
  /** Who entered since then is compared. A new share starts a new comparison. */
  holdoutSince: ts("holdout_since"),
  /** About an order the person made, not advertising: its emails go to people who are not subscribed, without an unsubscribe line. Only the owner sets it. */
  transactional: boolean("transactional").notNull().default(false),
  /** Who gets in, who leaves early and how often a person may come: Rules in lib/flows/types.ts. */
  rules: jsonb("rules").$type<unknown>().notNull().default({}),
  /** Tests of two ways (a split by chance with a winner), by the id of the split: since when it counts, and who won. */
  tests: jsonb("tests").$type<Record<string, { since: string; winner?: "yes" | "no"; at?: string }>>().notNull().default({}),
  createdAt: createdAt(),
});

export const campaigns = pgTable("campaigns", {
  id: id(),
  name: text("name").notNull(),
  subject: text("subject").notNull().default(""),
  previewText: text("preview_text").notNull().default(""),
  mode: campaignMode("mode").notNull().default("blocks"),
  blocks: jsonb("blocks").$type<unknown[]>().notNull().default([]),
  html: text("html").notNull().default(""),
  /** Where this email looks different from the brand. */
  styles: jsonb("styles").$type<Record<string, string>>(),
  filter: jsonb("filter").$type<unknown>(),
  status: campaignStatus("status").notNull().default("draft"),
  scheduledAt: ts("scheduled_at"),
  startedAt: ts("started_at"),
  finishedAt: ts("finished_at"),
  /** Why sending stopped by itself (provider trouble). Empty when the owner paused it. */
  pauseReason: text("pause_reason"),
  // A send an agent asked for, waiting for the owner.
  requestedSendAt: ts("requested_send_at"),
  requestNote: text("request_note"),
  requestedByKeyId: uuid("requested_by_key_id").references(() => agentKeys.id, { onDelete: "set null" }),
  requestedAt: ts("requested_at"),
  requestedRecipients: integer("requested_recipients"),
  declineReason: text("decline_reason"),
  /** Set when the recipient list was fixed ahead of the send time (an approved request). */
  recipientsFixedAt: ts("recipients_fixed_at"),
  /** Set for an email that is a step of a flow. It is sent by the flow, one person at a time, and never shows in the campaign list. */
  flowId: uuid("flow_id").references(() => flows.id, { onDelete: "cascade" }),
  /** email, sms or whatsapp. */
  channel: text("channel").notNull().default("email"),
  /** The message of an SMS or WhatsApp campaign. */
  text: text("text").notNull().default(""),
  topicId: uuid("topic_id").references(() => topics.id, { onDelete: "set null" }),
  abTest: jsonb("ab_test").$type<AbTest>(),
  /** "a" or "b", once the test group has decided. */
  abWinner: text("ab_winner"),
  abDecidedAt: ts("ab_decided_at"),
  /** A discount code made in the shop when sending starts; shown by {{coupon}}. */
  coupon: jsonb("coupon").$type<CouponSettings>(),
  couponCode: text("coupon_code"),
  couponMadeAt: ts("coupon_made_at"),
  /** When the shared code ends. Empty for one without an end, and for codes made before this was kept. */
  couponExpiresAt: ts("coupon_expires_at"),
  /** The blog posts in this email, kept when it was sent, scheduled or asked for, by the feed's address. A draft shows the newest instead. */
  posts: jsonb("posts").$type<Record<string, FeedPost[]>>(),
  /** When each person gets it: once, zone or habit (lib/campaigns/timing-types.ts). */
  sendTime: text("send_time").notNull().default("once"),
  sendHour: integer("send_hour").notNull().default(10),
  /** Goes out even to people who had another email within the owner's message limit. */
  ignoreLimit: boolean("ignore_limit").notNull().default(false),
  /** The campaign this one is sent again for: only people who got that one and did not open it. No foreign key on purpose: were it gone, nobody matches. */
  resendOf: uuid("resend_of"),
  /** This share of the people, picked at random, gets nothing, so the report can show what the campaign really added. */
  holdoutPercent: integer("holdout_percent").notNull().default(0),
  createdAt: createdAt(),
});

/** People who were meant to get a campaign and were held back to compare with. */
export const campaignHoldouts = pgTable(
  "campaign_holdouts",
  {
    campaignId: uuid("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id").notNull().references(() => contacts.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.campaignId, t.contactId] }), index("campaign_holdouts_contact").on(t.contactId)],
);

/** One person's way through one flow. A person goes through a flow once for each occasion (entry key). */
export const flowRuns = pgTable(
  "flow_runs",
  {
    id: id(),
    flowId: uuid("flow_id").notNull().references(() => flows.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id").notNull().references(() => contacts.id, { onDelete: "cascade" }),
    /** How many steps the person has passed. Runs from before branches also used it as the place of the next step. */
    step: integer("step").notNull().default(0),
    /** The id of the step that comes next; "" at the end; null for a run that has not moved since branches came. */
    stepId: text("step_id"),
    /** What brought the person in this time: "" for triggers that happen once, otherwise a cart, a day, a year or an event. */
    entryKey: text("entry_key").notNull().default(""),
    /** waiting, done, left, or skipped: the flow's rules did not let them in, so they are in no number */
    status: text("status").notNull().default("waiting"),
    reason: text("reason"),
    /** The step they wait at. `step_id` is where they go on, which after a wait is the step behind it. */
    waitingAt: text("waiting_at"),
    /** What wakes them: "order", "click" or "event:<name>". "!" once it happened. */
    waitingFor: text("waiting_for"),
    /** When that wait began: what happened before does not end it. */
    waitingSince: timestamp("waiting_since", { withTimezone: true }),
    nextAt: timestamp("next_at", { withTimezone: true }).notNull().defaultNow(),
    /** A worker is on it until then. If the worker dies, the hold runs out and another takes over. */
    heldUntil: ts("held_until"),
    /** Held back to compare with (flows.holdout_percent). */
    heldOut: boolean("held_out").notNull().default(false),
    enteredAt: timestamp("entered_at", { withTimezone: true }).notNull().defaultNow(),
    /** How many times in a row moving this run went wrong. Back to 0 once it moves; after a few the person leaves the flow. */
    tries: integer("tries").notNull().default(0),
  },
  (t) => [uniqueIndex("flow_runs_entry").on(t.flowId, t.contactId, t.entryKey),
    // Nobody is in the same flow twice at the same time, even when two events arrive at once.
    // Two orders are two occasions: their messages must not wait for each other.
    uniqueIndex("flow_runs_one_waiting").on(t.flowId, t.contactId).where(sql`status = 'waiting' and entry_key not like 'order:%'`), index("flow_runs_due").on(t.status, t.nextAt), index("flow_runs_contact").on(t.contactId), index("flow_runs_flow_status").on(t.flowId, t.status)],
);

/** Each step a person passed, once. Keeps a step from happening twice, and is what the numbers on the canvas count. */
export const flowPasses = pgTable(
  "flow_passes",
  {
    runId: uuid("run_id").notNull().references(() => flowRuns.id, { onDelete: "cascade" }),
    stepId: text("step_id").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    /** yes or no for splits and "wait until"; sent, skipped or failed for what goes out; otherwise null. */
    outcome: text("outcome"),
  },
  (t) => [primaryKey({ columns: [t.runId, t.stepId] }), index("flow_passes_step").on(t.stepId, t.at)],
);

export const suppressions = pgTable("suppressions", {
  email: text("email").primaryKey(),
  reason: suppressionReason("reason").notNull(),
  campaignId: uuid("campaign_id").references(() => campaigns.id, { onDelete: "set null" }),
  createdAt: createdAt(),
});

export const savedFilters = pgTable("saved_filters", {
  id: id(),
  name: text("name").notNull(),
  filter: jsonb("filter").$type<unknown>().notNull(),
  /** When the filter itself last changed. Sizes from before that are of other people. */
  countedSince: ts("counted_since"),
  createdAt: createdAt(),
});

/** How many subscribed people a saved filter had, once a day. */
export const segmentSizes = pgTable(
  "segment_sizes",
  {
    filterId: uuid("filter_id").notNull().references(() => savedFilters.id, { onDelete: "cascade" }),
    day: date("day", { mode: "string" }).notNull(),
    people: integer("people").notNull(),
  },
  (t) => [primaryKey({ columns: [t.filterId, t.day] })],
);

/** No longer used: mail providers are in `connections`. Dropped in a later release. */
export const providers = pgTable(
  "providers",
  {
    id: id(),
    kind: providerKind("kind").notNull(),
    config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
    secret: text("secret").notNull(),
    fromName: text("from_name").notNull(),
    fromEmail: text("from_email").notNull(),
    ratePerSecond: integer("rate_per_second").notNull().default(10),
    active: boolean("active").notNull().default(false),
    lastNotificationAt: ts("last_notification_at"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("providers_one_active").on(t.active).where(sql`${t.active} = true`)],
);

export const sends = pgTable(
  "sends",
  {
    id: id(),
    campaignId: uuid("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id").references(() => contacts.id, { onDelete: "set null" }),
    email: text("email").notNull(),
    status: sendStatus("status").notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: ts("next_attempt_at"),
    claimedAt: ts("claimed_at"),
    handedAt: ts("handed_at"),
    sentAt: ts("sent_at"),
    providerMessageId: text("provider_message_id"),
    error: text("error"),
    firstOpenedAt: ts("first_opened_at"),
    firstClickedAt: ts("first_clicked_at"),
    /** "a" or "b" for the test group of an A/B test. */
    variant: text("variant"),
    /** Where an SMS or WhatsApp campaign goes. */
    phone: text("phone"),
    createdAt: createdAt(),
    /** A flow email that a person may get again for a new occasion (a cart, a year, an event): the run's entry key. "" otherwise. */
    entryKey: text("entry_key").notNull().default(""),
  },
  (t) => [
    uniqueIndex("sends_campaign_email_entry").on(t.campaignId, t.email, t.entryKey),
    index("sends_campaign_status").on(t.campaignId, t.status, t.nextAttemptAt),
    index("sends_provider_message").on(t.providerMessageId),
    index("sends_contact").on(t.contactId),
    index("sends_sent_at").on(t.sentAt),
    index("sends_handed_at").on(t.handedAt),
    index("sends_first_opened_at").on(t.firstOpenedAt),
    index("sends_first_clicked_at").on(t.firstClickedAt),
    // Only the few emails on their way out: looked through every minute (recoverStuckSends).
    index("sends_claimed").on(t.claimedAt).where(sql`${t.status} = 'sending'`),
    index("sends_handing").on(t.handedAt).where(sql`${t.status} = 'handing'`),
    // Emails of people deleted earlier, looked for by address when someone is deleted.
    index("sends_no_contact").on(t.email).where(sql`${t.contactId} is null`),
  ],
);

/** Tests people sent themselves from the editor. */
export const testSends = pgTable(
  "test_sends",
  {
    id: id(),
    campaignId: uuid("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
    /** An email address, or a phone number for a text. */
    sentTo: text("sent_to").notNull(),
    /** a or b for a campaign with an A/B test */
    variant: text("variant"),
    ok: boolean("ok").notNull(),
    error: text("error"),
    createdAt: createdAt(),
  },
  (t) => [index("test_sends_campaign").on(t.campaignId, t.createdAt)],
);

export const links = pgTable(
  "links",
  {
    id: id(),
    campaignId: uuid("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("links_campaign_url").on(t.campaignId, t.url)],
);

export const events = pgTable(
  "events",
  {
    id: id(),
    sendId: uuid("send_id").references(() => sends.id, { onDelete: "cascade" }),
    campaignId: uuid("campaign_id").references(() => campaigns.id, { onDelete: "cascade" }),
    kind: eventKind("kind").notNull(),
    linkId: uuid("link_id").references(() => links.id, { onDelete: "set null" }),
    meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index("events_campaign_kind").on(t.campaignId, t.kind), index("events_send").on(t.sendId), index("events_kind_created").on(t.kind, t.createdAt)],
);

export type FormContent = {
  heading: string;
  text: string;
  button: string;
  success: string;
  askFirstName: boolean;
  background: string;
  ink: string;
  accent: string;
  /** Forms made before phones could be asked for have none of these. */
  askPhone?: boolean;
  /** What the visitor agrees to by giving a number. Shown under the field. */
  phoneNote?: string;
  phoneChannels?: ("sms" | "whatsapp")[];
  /** Ask for the email first, and for the name and phone on a second step, once the email is safe. */
  steps?: boolean;
  stepHeading?: string;
  /** A wheel that gives everyone who signs up one prize. Codes and odds never leave the server before the draw. */
  wheel?: { /** How the prize is shown; a wheel when left out. */ game?: FormGame; prizes: { label: string; code?: string; weight: number }[] } | null;
  /** Questions before the email. The products named most often by the answers are the result. */
  quiz?: FormQuiz | null;
  /** Words on the small tab that stays after somebody closed the form. Without them there is no tab. */
  teaser?: string;
};
export type FormGame = "wheel" | "scratch" | "gift";
export type FormQuiz = {
  questions: { /** The answer goes to the contact's field quiz_<key>. */ key: string; text: string; options: { label: string; /** Inboxmill's product ids. */ products?: string[] }[] }[];
  /** Above the email field, and above the result. */
  ask?: string;
  result?: string;
};
/** Who sees a form: whatever is set must all be true. */
export type FormWho = { visitor?: "new" | "returning"; device?: "phone" | "computer"; source?: string; cartMin?: number; cartMax?: number; countries?: string[] };
export type FormTrigger = { when: "delay" | "scroll" | "exit"; seconds: number; percent: number; pages: string; againAfterDays: number; who?: FormWho };

/** A signup form shown on the shop's website by the script. */
export const forms = pgTable("forms", {
  id: id(),
  name: text("name").notNull(),
  kind: formKind("kind").notNull(),
  status: formStatus("status").notNull().default("draft"),
  content: jsonb("content").$type<FormContent>().notNull(),
  trigger: jsonb("trigger").$type<FormTrigger>().notNull(),
  tags: jsonb("tags").$type<string[]>().notNull().default([]),
  /** New people must click a link in an email before they are subscribed. */
  confirm: boolean("confirm").notNull().default(true),
  /** The other version of an A/B test. While it is set, half the visitors see it. */
  contentB: jsonb("content_b").$type<FormContent>(),
  testStartedAt: ts("test_started_at"),
  createdAt: createdAt(),
});

/** What someone won on a form's wheel. One draw for each person and form: spinning again shows the same prize. */
export const formPrizes = pgTable(
  "form_prizes",
  {
    formId: uuid("form_id").notNull().references(() => forms.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id").notNull().references(() => contacts.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    code: text("code"),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.formId, t.contactId] })],
);

/** When somebody first signed up through a form, kept once the activity it was in is cleaned up (lib/site/events.ts). */
export const formSignups = pgTable(
  "form_signups",
  {
    formId: uuid("form_id").notNull().references(() => forms.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id").notNull().references(() => contacts.id, { onDelete: "cascade" }),
    at: ts("at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.formId, t.contactId] })],
);

/** The owner's own websites. Activity is recorded only from these, and only links to these carry a reader's identity. */
export const sites = pgTable("sites", { host: text("host").primaryKey(), createdAt: createdAt() });

/** A browser on the shop's site. The id is made by the script and kept in a first-party cookie. */
export const visitors = pgTable("visitors", {
  id: uuid("id").primaryKey(),
  contactId: uuid("contact_id").references(() => contacts.id, { onDelete: "set null" }),
  firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  /** How we know whose browser this is: "link" for a link in an email, which may have been forwarded, or "signup". Null for browsers from before this was kept. */
  knownBy: text("known_by"),
});

export type SiteProduct = { id?: string; name?: string; price?: number; url?: string; image?: string };
export const siteEvents = pgTable(
  "site_events",
  {
    id: id(),
    visitorId: uuid("visitor_id").notNull().references(() => visitors.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id").references(() => contacts.id, { onDelete: "cascade" }),
    kind: siteEventKind("kind").notNull(),
    url: text("url").notNull(),
    title: text("title"),
    product: jsonb("product").$type<SiteProduct>(),
    formId: uuid("form_id").references(() => forms.id, { onDelete: "set null" }),
    /** Which version of a form under an A/B test: a or b. */
    variant: text("variant"),
    createdAt: createdAt(),
  },
  (t) => [index("site_events_contact").on(t.contactId, t.createdAt), index("site_events_visitor").on(t.visitorId), index("site_events_form").on(t.formId, t.kind), index("site_events_created").on(t.createdAt)],
);

/** The connected shop. One row at most. */
export const shops = pgTable("shops", {
  id: id(),
  kind: text("kind").notNull().default("woocommerce"),
  url: text("url").notNull(),
  /** The keys used to talk to the shop. */
  connectionId: uuid("connection_id").references(() => connections.id, { onDelete: "set null" }),
  /** No longer used: the keys are in `connections`. Dropped in a later release. */
  consumerKey: text("consumer_key"),
  /** No longer used, see above. */
  secret: text("secret"),
  currency: text("currency").notNull().default("EUR"),
  /** True if the shop tells Inboxmill about changes itself. Otherwise only the regular check does. */
  webhooks: boolean("webhooks").notNull().default(false),
  /** How far the copy got: the newest change time seen, as the shop wrote it. */
  productsCursor: text("products_cursor"),
  ordersCursor: text("orders_cursor"),
  /** Which page comes next when many rows share one change time. */
  productsPage: integer("products_page").notNull().default(1),
  ordersPage: integer("orders_page").notNull().default(1),
  lastSyncAt: ts("last_sync_at"),
  lastError: text("last_error"),
  createdAt: createdAt(),
});

export const products = pgTable("products", {
  id: id(),
  externalId: text("external_id").notNull().unique(),
  name: text("name").notNull(),
  sku: text("sku"),
  priceCents: bigint("price_cents", { mode: "number" }),
  url: text("url"),
  image: text("image"),
  status: text("status").notNull().default("publish"),
  /** Null when the shop does not say. */
  inStock: boolean("in_stock"),
  /** How many are left, over all variants. Null when the shop does not count them or does not say. */
  stock: integer("stock"),
  /** When that number last changed. */
  stockAt: ts("stock_at"),
  /** Names of the shop's categories or collections it is in. Null when the shop did not say. */
  categories: jsonb("categories").$type<string[]>(),
  /** When it last came back after being sold out. */
  restockedAt: ts("restocked_at"),
  /** The price before the last drop, and when it dropped. Emptied when the price goes up again. */
  priceBeforeCents: bigint("price_before_cents", { mode: "number" }),
  priceDroppedAt: ts("price_dropped_at"),
  /** When Inboxmill first saw it. */
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  // What visitors do on the shop's pages is matched by SKU or by address (see productOf in lib/shop/personal.ts, which uses this same expression).
}, (t) => [index("products_sku").on(t.sku), index("products_page").on(sql`rtrim(split_part(split_part(${t.url}, '#', 1), '?', 1), '/')`)]);

/** Products bought by the same people, the strongest pairs of each product. Counted once a night. `product` and `other` are the shop's ids. */
export const productPairs = pgTable(
  "product_pairs",
  { product: text("product").notNull(), other: text("other").notNull(), people: integer("people").notNull() },
  (t) => [primaryKey({ columns: [t.product, t.other] })],
);

/** Someone asked to hear when a sold-out product is back. One open request per person and product. */
export const stockAlerts = pgTable(
  "stock_alerts",
  {
    id: id(),
    contactId: uuid("contact_id").notNull().references(() => contacts.id, { onDelete: "cascade" }),
    productId: uuid("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
    /** When a flow took it up. */
    notifiedAt: ts("notified_at"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("stock_alerts_open").on(t.contactId, t.productId).where(sql`${t.notifiedAt} is null`), index("stock_alerts_product").on(t.productId)],
);

export type OrderItem = { productId: string; name: string; sku?: string; quantity: number; /** Left out when the shop does not say. */ totalCents?: number };
export const orders = pgTable(
  "orders",
  {
    id: id(),
    externalId: text("external_id").notNull().unique(),
    number: text("number").notNull(),
    /** Lower case. Null when the shop sent something that is not an address. */
    email: text("email"),
    contactId: uuid("contact_id").references(() => contacts.id, { onDelete: "set null" }),
    status: text("status").notNull(),
    totalCents: bigint("total_cents", { mode: "number" }).notNull(),
    currency: text("currency").notNull(),
    placedAt: timestamp("placed_at", { withTimezone: true }).notNull(),
    items: jsonb("items").$type<OrderItem[]>().notNull().default([]),
    /** The campaign that earned this order: the contact clicked in it in the days before ordering (lib/shop/link.ts). */
    campaignId: uuid("campaign_id").references(() => campaigns.id, { onDelete: "set null" }),
    /** The very email that earned it. */
    sendId: uuid("send_id").references(() => sends.id, { onDelete: "set null" }),
    /** click or open */
    creditedBy: text("credited_by"),
    /** none, shipped or delivered. Null for an order copied before this was kept: what happened to it is not news. */
    stage: text("stage"),
    refundedCents: bigint("refunded_cents", { mode: "number" }),
    /** Where it went: two letters, upper case. Null when the shop did not say. */
    country: text("country"),
    city: text("city"),
    tracking: jsonb("tracking").$type<{ number?: string; url?: string; carrier?: string }>(),
    createdAt: createdAt(),
  },
  (t) => [index("orders_contact").on(t.contactId, t.placedAt), index("orders_email").on(t.email), index("orders_placed").on(t.placedAt), index("orders_campaign").on(t.campaignId), index("orders_send").on(t.sendId)],
);

/** How many days one piece of a product lasts, learnt each night from people who bought it again (lib/shop/refill.ts). */
export const productGaps = pgTable("product_gaps", {
  /** The shop's id of the product. */
  product: text("product").primaryKey(),
  days: doublePrecision("days").notNull(),
  people: integer("people").notNull(),
});

/** What we expect of a customer, worked out from their paid orders. One row per contact who bought. */
export const predictions = pgTable(
  "predictions",
  {
    contactId: uuid("contact_id").primaryKey().references(() => contacts.id, { onDelete: "cascade" }),
    orders: integer("orders").notNull(),
    avgOrderCents: bigint("avg_order_cents", { mode: "number" }).notNull(),
    /** Days between orders, the person's own pulled toward the shop's typical one. */
    gapDays: doublePrecision("gap_days").notNull(),
    lastOrderAt: timestamp("last_order_at", { withTimezone: true }).notNull(),
    nextOrderAt: timestamp("next_order_at", { withTimezone: true }).notNull(),
    /** low, medium or high: how likely they are not to order again */
    risk: text("risk").notNull(),
    /** champions, loyal, promising, new, at_risk or lost. Empty until the next nightly count. */
    customerGroup: text("customer_group"),
    /** Expected spend in the next 12 months. */
    expectedCents: bigint("expected_cents", { mode: "number" }).notNull(),
    computedAt: timestamp("computed_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("predictions_risk").on(t.risk), index("predictions_group").on(t.customerGroup), index("predictions_next").on(t.nextOrderAt)],
);

/** Someone who came from one customer group into another, seen once a night. The same group on both sides: the first sight of them, no move. */
export const groupMoves = pgTable(
  "group_moves",
  {
    id: id(),
    contactId: uuid("contact_id").notNull().references(() => contacts.id, { onDelete: "cascade" }),
    /** Null: they were no customer before. */
    fromGroup: text("from_group"),
    /** Null: their orders went away. */
    toGroup: text("to_group"),
    at: ts("at").notNull(),
  },
  (t) => [index("group_moves_contact").on(t.contactId, t.at), index("group_moves_at").on(t.at)],
);

/** Small settings kept as one row each: "quiet", "vapid", "janus". Secrets inside are encrypted. */
export const settings = pgTable("settings", { key: text("key").primaryKey(), value: jsonb("value").$type<Record<string, unknown>>().notNull() });

/** Every SMS, WhatsApp message and push that was tried. Written before the provider is called, so a step is never sent twice. */
export const messages = pgTable(
  "messages",
  {
    id: id(),
    runId: uuid("run_id").references(() => flowRuns.id, { onDelete: "set null" }),
    stepId: text("step_id"),
    contactId: uuid("contact_id").references(() => contacts.id, { onDelete: "set null" }),
    /** sms, whatsapp or push */
    channel: text("channel").notNull(),
    to: text("to").notNull(),
    body: text("body").notNull(),
    /** handing, sent or failed */
    status: text("status").notNull().default("handing"),
    providerId: text("provider_id"),
    error: text("error"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("messages_run_step").on(t.runId, t.stepId), index("messages_provider").on(t.providerId), index("messages_contact").on(t.contactId), index("messages_created").on(t.createdAt)],
);

/**
 * Numbers whose owner took their agreement to texts back, for example by replying STOP. Kept apart from the contact, so it still holds
 * after the contact is deleted or the number comes back under another address. Only a keyed hash of the number, which nobody can read back.
 */
export const textStops = pgTable("text_stops", { phoneHash: text("phone_hash").notNull(), channel: text("channel").notNull(), createdAt: createdAt() }, (t) => [primaryKey({ columns: [t.phoneHash, t.channel] })]);

/** A browser that agreed to notifications. Whose browser it is comes from the visitor. */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: id(),
    endpoint: text("endpoint").notNull().unique(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    visitorId: uuid("visitor_id").notNull().references(() => visitors.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [index("push_subscriptions_visitor").on(t.visitorId)],
);

export const imports = pgTable("imports", {
  id: id(),
  status: importStatus("status").notNull().default("queued"),
  fileName: text("file_name").notNull(),
  mapping: jsonb("mapping").$type<Record<string, unknown>>().notNull(),
  csv: text("csv").notNull(),
  total: integer("total").notNull().default(0),
  added: integer("added").notNull().default(0),
  updated: integer("updated").notNull().default(0),
  skipped: integer("skipped").notNull().default(0),
  skipReasons: jsonb("skip_reasons").$type<Record<string, number>>().notNull().default({}),
  error: text("error"),
  /** Who started the import (their email), and when they confirmed that these people agreed to get email. */
  startedBy: text("started_by"),
  consentAt: ts("consent_at"),
  /** Last sign of life from the job working on this import. */
  heartbeatAt: ts("heartbeat_at"),
  createdAt: createdAt(),
});

// ---- Sign-in (Better Auth). Field names follow Better Auth's defaults.
const authTs = (name: string) => timestamp(name, { withTimezone: true });

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: authTs("created_at").notNull().defaultNow(),
  updatedAt: authTs("updated_at").notNull().defaultNow(),
  /** owner, admin, editor or viewer. See lib/roles.ts. */
  role: text("role").notNull().default("viewer"),
  /** The language this person reads the app in: en, sr or de. Null: their browser's. */
  locale: text("locale"),
}, (t) => [
  // One owner. The database refuses a second even when two sign-ups arrive at once.
  uniqueIndex("user_one_owner").on(t.role).where(sql`${t.role} = 'owner'`),
]);

/** A link that lets one person make an account with a given role. Only the token's hash is kept. */
export const invitations = pgTable(
  "invitations",
  {
    id: id(),
    email: text("email").notNull(),
    /** admin, editor or viewer */
    role: text("role").notNull(),
    tokenHash: text("token_hash").notNull(),
    invitedBy: text("invited_by").references(() => user.id, { onDelete: "set null" }),
    expiresAt: ts("expires_at").notNull(),
    acceptedAt: ts("accepted_at"),
    revokedAt: ts("revoked_at"),
    /** The workspace the person is invited to (a row of `workspaces`); empty for the default workspace. */
    workspaceId: uuid("workspace_id"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("invitations_token").on(t.tokenHash), index("invitations_email").on(t.email)],
);

export const session = pgTable("session", {
  id: text("id").primaryKey(),
  expiresAt: authTs("expires_at").notNull(),
  token: text("token").notNull().unique(),
  createdAt: authTs("created_at").notNull().defaultNow(),
  updatedAt: authTs("updated_at").notNull().defaultNow(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
});

export const account = pgTable("account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: authTs("access_token_expires_at"),
  refreshTokenExpiresAt: authTs("refresh_token_expires_at"),
  scope: text("scope"),
  password: text("password"),
  createdAt: authTs("created_at").notNull().defaultNow(),
  updatedAt: authTs("updated_at").notNull().defaultNow(),
});

export const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: authTs("expires_at").notNull(),
  createdAt: authTs("created_at").notNull().defaultNow(),
  updatedAt: authTs("updated_at").notNull().defaultNow(),
});

/** The owner's chat with Janus. One conversation (session) is shown at a time; "New chat" starts another. */
export const janusMessages = pgTable(
  "janus_messages",
  {
    id: id(),
    sessionId: text("session_id").notNull(),
    role: text("role").$type<"you" | "janus">().notNull(),
    text: text("text").notNull(),
    /** True when this is not Janus's answer but a note that it could not be reached or refused. */
    error: boolean("error").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [index("janus_messages_session").on(t.sessionId, t.createdAt)],
);

/** Discount codes made for one person each. The row comes first and the shop second, so a code is never made and forgotten. */
export const couponCodes = pgTable(
  "coupon_codes",
  {
    id: id(),
    campaignId: uuid("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id").notNull().references(() => contacts.id, { onDelete: "cascade" }),
    /** The occasion, for emails a person can get more than once. The same as in sends. */
    entryKey: text("entry_key").notNull().default(""),
    code: text("code").notNull(),
    expiresAt: ts("expires_at").notNull(),
    /** When the shop said it has it. */
    madeAt: ts("made_at"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("coupon_codes_person").on(t.campaignId, t.contactId, t.entryKey)],
);
