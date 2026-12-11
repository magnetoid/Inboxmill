// Topics: what campaigns are about. Everyone subscribed gets every topic until they say no to one.
import { and, asc, eq, inArray, notInArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, topicOptouts, topics } from "@/db/schema";
import { getT } from "@/lib/i18n/server";
import { m } from "@/lib/i18n/translate";

export type Topic = { id: string; name: string; description: string };
type Result = { ok: true } | { ok: false; error: string };
const MAX_TOPICS = 30;

export async function listTopics(): Promise<Topic[]> {
  return db.select({ id: topics.id, name: topics.name, description: topics.description }).from(topics).orderBy(asc(topics.position), asc(topics.createdAt));
}

function clean(input: { name: string; description?: string }): { name: string; description: string } | { error: string } {
  const name = String(input.name ?? "").trim().slice(0, 80);
  if (!name) return { error: m("Give the topic a name.") };
  return { name, description: String(input.description ?? "").trim().slice(0, 300) };
}
async function nameTaken(name: string, except?: string): Promise<boolean> {
  const [hit] = await db.select({ id: topics.id }).from(topics).where(sql`lower(${topics.name}) = lower(${name})`);
  return !!hit && hit.id !== except;
}

export async function addTopic(input: { name: string; description?: string }): Promise<{ ok: true; topic: Topic } | { ok: false; error: string }> {
  const v = clean(input);
  if ("error" in v) return { ok: false, error: v.error };
  if (await nameTaken(v.name)) return { ok: false, error: m("There is already a topic with that name.") };
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(topics);
  if (n >= MAX_TOPICS) {
    const t = await getT();
    return { ok: false, error: t("You can have at most {max} topics.", { max: MAX_TOPICS }) };
  }
  const [row] = await db.insert(topics).values({ ...v, position: n }).onConflictDoNothing().returning();
  if (!row) return { ok: false, error: m("There is already a topic with that name.") };
  return { ok: true, topic: { id: row.id, name: row.name, description: row.description } };
}

export async function updateTopic(id: string, input: { name: string; description?: string }): Promise<Result> {
  const v = clean(input);
  if ("error" in v) return { ok: false, error: v.error };
  if (await nameTaken(v.name, id)) return { ok: false, error: m("There is already a topic with that name.") };
  const [row] = await db.update(topics).set(v).where(eq(topics.id, id)).returning({ id: topics.id });
  return row ? { ok: true } : { ok: false, error: m("That topic no longer exists.") };
}

/** Campaigns about it keep going, without a topic. */
export async function deleteTopic(id: string): Promise<void> {
  await db.delete(topics).where(eq(topics.id, id));
}

export async function topicExists(id: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return false;
  const [t] = await db.select({ id: topics.id }).from(topics).where(eq(topics.id, id));
  return !!t;
}

/** Every topic, and whether this person still gets it. */
export async function preferencesOf(contactId: string): Promise<(Topic & { wanted: boolean })[]> {
  const [all, out] = await Promise.all([listTopics(), db.select({ id: topicOptouts.topicId }).from(topicOptouts).where(eq(topicOptouts.contactId, contactId))]);
  const no = new Set(out.map((o) => o.id));
  return all.map((t) => ({ ...t, wanted: !no.has(t.id) }));
}

/** The person keeps the topics in `wanted` and says no to every other one. Unknown ids are ignored. */
export async function savePreferences(contactId: string, wanted: string[]): Promise<void> {
  const keep = wanted.filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  await db.transaction(async (tx) => {
    if (keep.length) await tx.delete(topicOptouts).where(and(eq(topicOptouts.contactId, contactId), inArray(topicOptouts.topicId, keep)));
    const others = await tx.select({ id: topics.id }).from(topics).where(keep.length ? notInArray(topics.id, keep) : undefined);
    if (others.length) await tx.insert(topicOptouts).values(others.map((t) => ({ contactId, topicId: t.id }))).onConflictDoNothing();
  });
}

/** How many campaigns name each topic, for the list on screen. */
export async function topicUse(): Promise<Map<string, number>> {
  const rows = await db.select({ id: campaigns.topicId, n: sql<number>`count(*)::int` }).from(campaigns).where(sql`${campaigns.topicId} is not null`).groupBy(campaigns.topicId);
  return new Map(rows.map((r) => [r.id!, r.n]));
}
