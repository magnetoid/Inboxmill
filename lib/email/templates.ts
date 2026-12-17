import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { templates } from "@/db/schema";
import { parseBlocks, type Block } from "./blocks";
import type { Template } from "./designs";
import { themeSchema, type ThemePatch } from "./theme";
import { m } from "@/lib/i18n/translate";

export { STARTERS, type Template } from "./designs";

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
