import { desc, eq, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, flows, savedFilters } from "@/db/schema";
import { m } from "@/lib/i18n/translate";
import { latestSizes, recordSize } from "./growth";
import { countRecipients, parseFilter, segmentIds, type Filter } from "./filter";

export type SavedFilter = { id: string; name: string; filter: Filter };

/** Something about a saved filter the owner or the agent has to change, in plain words. */
export class FilterError extends Error {}

/** `count` is the size written down last: on save, after an import and every night. With `live` every filter is counted now, which is slow on a big list. */
export async function listSavedFilters(opts: { live?: boolean } = {}): Promise<(SavedFilter & { count: number })[]> {
  const rows = await db.select().from(savedFilters).orderBy(desc(savedFilters.createdAt));
  const sizes = opts.live ? null : await latestSizes();
  const out = [];
  // One after another: each count can go through all contacts, and there are few connections.
  for (const r of rows) {
    const filter = parseFilter(r.filter);
    out.push({ id: r.id, name: r.name, filter, count: sizes?.get(r.id) ?? (await countRecipients(filter)) });
  }
  return out;
}

export async function getSavedFilter(id: string): Promise<SavedFilter | null> {
  const [r] = await db.select().from(savedFilters).where(eq(savedFilters.id, id));
  return r ? { id: r.id, name: r.name, filter: parseFilter(r.filter) } : null;
}

/** Every saved filter this one leads to, at any distance. */
async function leadsTo(filter: Filter): Promise<Set<string>> {
  const all = new Map((await db.select().from(savedFilters)).map((r) => [r.id, r]));
  const seen = new Set<string>();
  const next = segmentIds(filter);
  while (next.length) {
    const id = next.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const row = all.get(id);
    if (row) next.push(...segmentIds(parseFilter(row.filter)));
  }
  return seen;
}

export async function upsertSavedFilter(input: { id?: string; name: string; filter: Filter }): Promise<string> {
  if (!input.id) {
    const [r] = await db.insert(savedFilters).values({ name: input.name, filter: input.filter, countedSince: new Date() }).returning({ id: savedFilters.id });
    await recordSize(r.id, input.filter);
    return r.id;
  }
  if ((await leadsTo(input.filter)).has(input.id)) throw new FilterError(m("This filter leads back to itself through a segment in it. Take that segment out."));
  // Other conditions are other people: their number is not compared with the one from before.
  const changed = sql`case when ${savedFilters.filter} = ${JSON.stringify(input.filter)}::jsonb then ${savedFilters.countedSince} else now() end`;
  await db.update(savedFilters).set({ name: input.name, filter: input.filter, countedSince: changed }).where(eq(savedFilters.id, input.id));
  await recordSize(input.id, input.filter);
  // The filters this one is part of find other people now too.
  for (const r of await db.select().from(savedFilters).where(ne(savedFilters.id, input.id))) {
    const filter = parseFilter(r.filter);
    if ((await leadsTo(filter)).has(input.id)) await recordSize(r.id, filter).catch((e) => console.error("[segments] could not count a saved filter", r.id, e instanceof Error ? e.message : e));
  }
  return input.id;
}

export type Use = { kind: "filter" | "campaign" | "flow"; id: string; name: string; /** The owner already turned it on or asked for it to go out: it sends without another look at who gets it. */ running: boolean };

/** What names this saved filter: other filters, campaigns that did not go out yet, and flows with their emails. */
async function usesOf(id: string): Promise<Use[]> {
  const has = (column: unknown) => sql`${column}::text like ${`%${id}%`}`;
  const [inFilters, inCampaigns, inFlows] = await Promise.all([
    db.select({ id: savedFilters.id, name: savedFilters.name }).from(savedFilters).where(sql`${ne(savedFilters.id, id)} and ${has(savedFilters.filter)}`),
    db
      .select({ id: campaigns.id, name: campaigns.name, status: campaigns.status })
      .from(campaigns)
      .where(sql`${campaigns.flowId} is null and ${campaigns.status} not in ('sent', 'cancelled') and (${has(campaigns.filter)} or ${has(campaigns.blocks)} or ${has(campaigns.abTest)})`),
    db
      .select({ id: flows.id, name: flows.name, status: flows.status })
      .from(flows)
      .where(sql`${has(flows.steps)} or ${has(flows.rules)} or exists (select 1 from ${campaigns} where ${campaigns.flowId} = ${flows.id} and ${has(campaigns.blocks)})`),
  ]);
  return [
    ...inFilters.map((f) => ({ kind: "filter" as const, ...f, running: false })),
    ...inCampaigns.map((c) => ({ kind: "campaign" as const, id: c.id, name: c.name, running: c.status !== "draft" })),
    ...inFlows.map((f) => ({ kind: "flow" as const, id: f.id, name: f.name, running: f.status !== "draft" })),
  ];
}

/** The flows and campaigns already under way that this filter reaches, also through other filters. */
export async function runningUses(id: string): Promise<string[]> {
  const out = new Set<string>();
  const seen = new Set<string>();
  const next = [id];
  while (next.length) {
    const at = next.pop()!;
    if (seen.has(at)) continue;
    seen.add(at);
    for (const u of await usesOf(at)) {
      if (u.kind === "filter") next.push(u.id);
      else if (u.running) out.add(u.name);
    }
  }
  return [...out];
}

/** Not while something uses it: whatever asks for a filter that is gone reaches nobody. */
export async function deleteSavedFilter(id: string): Promise<{ ok: true } | { ok: false; usedBy: string[] }> {
  const uses = await usesOf(id);
  if (uses.length) return { ok: false, usedBy: uses.map((u) => u.name) };
  await db.delete(savedFilters).where(eq(savedFilters.id, id));
  return { ok: true };
}
