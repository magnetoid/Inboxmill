import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { savedFilters } from "@/db/schema";
import { countRecipients, parseFilter, type Filter } from "./filter";

export type SavedFilter = { id: string; name: string; filter: Filter };

export async function listSavedFilters(): Promise<(SavedFilter & { count: number })[]> {
  const rows = await db.select().from(savedFilters).orderBy(desc(savedFilters.createdAt));
  return Promise.all(rows.map(async (r) => ({ id: r.id, name: r.name, filter: parseFilter(r.filter), count: await countRecipients(parseFilter(r.filter)) })));
}

export async function getSavedFilter(id: string): Promise<SavedFilter | null> {
  const [r] = await db.select().from(savedFilters).where(eq(savedFilters.id, id));
  return r ? { id: r.id, name: r.name, filter: parseFilter(r.filter) } : null;
}

export async function upsertSavedFilter(input: { id?: string; name: string; filter: Filter }): Promise<string> {
  if (input.id) {
    await db.update(savedFilters).set({ name: input.name, filter: input.filter }).where(eq(savedFilters.id, input.id));
    return input.id;
  }
  const [r] = await db.insert(savedFilters).values({ name: input.name, filter: input.filter }).returning({ id: savedFilters.id });
  return r.id;
}

export async function deleteSavedFilter(id: string) {
  await db.delete(savedFilters).where(eq(savedFilters.id, id));
}
