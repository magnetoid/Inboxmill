import { index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, ts } from "./columns";
import { campaigns, contacts, sends } from "./core";

/** A page of the owner's on this app's own address, /p/<slug>, for signing up. */
export const landingPages = pgTable("landing_pages", {
  id: id(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  /** In the browser's tab and in search results. */
  title: text("title").notNull().default(""),
  description: text("description").notNull().default(""),
  /** draft, live or paused */
  status: text("status").notNull().default("draft"),
  blocks: jsonb("blocks").$type<unknown[]>().notNull().default([]),
  styles: jsonb("styles").$type<Record<string, string>>(),
  /** How often it was opened, without remembering by whom. */
  views: integer("views").notNull().default(0),
  /** How many signed up on it. */
  signups: integer("signups").notNull().default(0),
  createdAt: createdAt(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

/** What someone answered to a question in an email. One for each email and question: answering again changes it. */
export const surveyAnswers = pgTable(
  "survey_answers",
  {
    id: id(),
    sendId: uuid("send_id").notNull().references(() => sends.id, { onDelete: "cascade" }),
    campaignId: uuid("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id").references(() => contacts.id, { onDelete: "set null" }),
    /** The block's id in the email. */
    block: text("block").notNull(),
    /** As it was asked and answered: a flow's email can change later. */
    question: text("question").notNull(),
    kind: text("kind").notNull(),
    /** 0 to 10, 1 to 5, or which of the words, from 0. */
    score: integer("score").notNull(),
    label: text("label").notNull(),
    words: text("words").notNull().default(""),
    answeredAt: ts("answered_at").notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("survey_answers_send").on(t.sendId, t.block), index("survey_answers_campaign").on(t.campaignId, t.block, t.answeredAt), index("survey_answers_contact").on(t.contactId)],
);
