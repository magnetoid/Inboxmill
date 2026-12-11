import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { templates } from "@/db/schema";
import { parseBlocks, type Block } from "./blocks";
import { themeSchema, type ThemePatch } from "./theme";
import { m } from "@/lib/i18n/translate";

export type Template = { id: string; name: string; blocks: Block[]; styles: ThemePatch | null };

const b = (id: string, x: object) => ({ id, ...x }) as Block;
/** The first-name field, kept out of the marked sentence: the editor translates starters when the owner picks one. */
const hi = (text: string) => text.replace("{name}", "{{first_name|there}}");
/** Layouts to start from. The owner's own come first in the list. */
export const STARTERS: Template[] = [
  {
    id: "starter:letter",
    name: m("Letter"),
    styles: null,
    blocks: [b("h", { type: "heading", text: m("What is new this month"), align: "left" }), b("t", { type: "text", text: hi(m("Hi {name},\n\nOpen with the one thing you want people to know.\n\nThen say why it matters to them.")) }), b("b", { type: "button", label: m("Read more"), href: "https://example.com" }), b("d", { type: "divider" }), b("e", { type: "text", text: m("Thanks for reading. Just reply if you have a question.") })],
  },
  {
    id: "starter:offer",
    name: m("Offer"),
    styles: null,
    blocks: [b("h", { type: "heading", text: m("20% off until Sunday"), align: "center" }), b("t", { type: "text", text: hi(m("Hi {name}, everything in the shop costs less this week.")), style: { align: "center" } }), b("b", { type: "button", label: m("Shop the offer"), href: "https://example.com" })],
  },
  {
    id: "starter:two",
    name: m("Two columns"),
    styles: null,
    blocks: [
      b("h", { type: "heading", text: m("Two things for you"), align: "center" }),
      b("c", { type: "columns", columns: [[b("a1", { type: "heading", text: m("First"), align: "left" }), b("a2", { type: "text", text: m("Say what it is in a sentence or two.") }), b("a3", { type: "button", label: m("See it"), href: "https://example.com" })], [b("b1", { type: "heading", text: m("Second"), align: "left" }), b("b2", { type: "text", text: m("Say what it is in a sentence or two.") }), b("b3", { type: "button", label: m("See it"), href: "https://example.com" })]] }),
    ],
  },
];

export async function listTemplates(): Promise<Template[]> {
  const rows = await db.select().from(templates).orderBy(desc(templates.createdAt));
  return rows.map((r) => ({ id: r.id, name: r.name, blocks: r.blocks as Block[], styles: (r.styles as ThemePatch) ?? null }));
}

export async function saveTemplate(name: string, blocks: unknown, styles: unknown): Promise<Template> {
  const [r] = await db
    .insert(templates)
    .values({ name: name.trim().slice(0, 200) || m("Untitled template"), blocks: parseBlocks(blocks), styles: styles ? themeSchema.parse(styles) : null })
    .returning();
  return { id: r.id, name: r.name, blocks: r.blocks as Block[], styles: (r.styles as ThemePatch) ?? null };
}

export async function deleteTemplate(id: string): Promise<void> {
  await db.delete(templates).where(eq(templates.id, id));
}
