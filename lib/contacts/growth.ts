// How many people each saved filter has, written down once a day, so the owner sees whether a segment grows.
import { and, asc, desc, eq, gte, inArray, lt, or, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { savedFilters, segmentSizes } from "@/db/schema";
import { countRecipients, parseFilter, type Filter } from "./filter";

const KEEP_DAYS = 400;
const day = (d: Date) => d.toISOString().slice(0, 10);

/** Today's number replaces an earlier one of the same day. */
export async function recordSize(filterId: string, filter: Filter, now: Date = new Date()): Promise<void> {
  const people = await countRecipients(filter);
  await db.insert(segmentSizes).values({ filterId, day: day(now), people }).onConflictDoUpdate({ target: [segmentSizes.filterId, segmentSizes.day], set: { people } });
}

export async function recordSizes(now: Date = new Date()): Promise<void> {
  for (const r of await db.select().from(savedFilters)) {
    try {
      await recordSize(r.id, parseFilter(r.filter), now);
    } catch (e) {
      console.error("[segments] could not count a saved filter", r.id, e instanceof Error ? e.message : e);
    }
  }
  await db.delete(segmentSizes).where(lt(segmentSizes.day, day(new Date(now.getTime() - KEEP_DAYS * 86_400_000))));
}

/** Since the conditions last changed: before that it was another segment. */
const sameConditions = or(isNull(savedFilters.countedSince), gte(segmentSizes.day, sql`(${savedFilters.countedSince} at time zone 'UTC')::date`));

/** The number written down last for each saved filter. It can be a day old; a filter without one is left out. */
export async function latestSizes(): Promise<Map<string, number>> {
  const rows = await db
    .selectDistinctOn([segmentSizes.filterId], { id: segmentSizes.filterId, people: segmentSizes.people })
    .from(segmentSizes)
    .innerJoin(savedFilters, eq(savedFilters.id, segmentSizes.filterId))
    .where(sameConditions)
    .orderBy(segmentSizes.filterId, desc(segmentSizes.day));
  return new Map(rows.map((r) => [r.id, r.people]));
}

export type Size = { day: string; people: number };
/** The sizes of the last `days`, oldest first, since the conditions last changed: before that it was another segment. */
export async function growthOf(filterIds: string[], days = 30, now: Date = new Date()): Promise<Map<string, Size[]>> {
  const out = new Map<string, Size[]>(filterIds.map((id) => [id, []]));
  if (!filterIds.length) return out;
  const rows = await db
    .select({ id: segmentSizes.filterId, day: segmentSizes.day, people: segmentSizes.people })
    .from(segmentSizes)
    .innerJoin(savedFilters, eq(savedFilters.id, segmentSizes.filterId))
    .where(
      and(
        inArray(segmentSizes.filterId, filterIds),
        gte(segmentSizes.day, day(new Date(now.getTime() - days * 86_400_000))),
        sameConditions,
      ),
    )
    .orderBy(asc(segmentSizes.day));
  for (const r of rows) out.get(r.id)!.push({ day: r.day, people: r.people });
  return out;
}
