import { and, desc, eq, gte, inArray, isNotNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { socialAccounts, socialFollowers, socialMetrics, socialPosts, socialPostTargets } from "@/db/schema";
import { ServiceError } from "@/lib/connectors/http";
import { noteState } from "@/lib/connectors/store";
import { zernioCall, zernioConnection } from "./zernio";

const DAY = 86_400_000;
const numbers = (o: unknown): Record<string, number> => Object.fromEntries(Object.entries((o ?? {}) as Record<string, unknown>).filter((e): e is [string, number] => typeof e[1] === "number" && Number.isFinite(e[1])));

/** Reads how posts of the last 90 days did, and how many follow each channel. Once an hour is plenty: that is how often Zernio asks the networks. */
export async function readMetrics(now: Date = new Date()): Promise<void> {
  const c = await zernioConnection();
  if (!c) return;
  let off: string | null = null;
  try {
    const targets = await db
      .select({ id: socialPostTargets.id, remoteId: socialPostTargets.remoteId })
      .from(socialPostTargets)
      .where(and(eq(socialPostTargets.status, "published"), isNotNull(socialPostTargets.remoteId), gte(socialPostTargets.publishedAt, new Date(now.getTime() - 90 * DAY))));
    for (let i = 0; i < targets.length; i += 100) {
      const part = targets.slice(i, i + 100);
      const r = await zernioCall<{ data: { postId: string | null; metrics: unknown }[] }>("/metrics/posts", { query: { postId: part.map((t) => t.remoteId).join(","), limit: 100 } });
      for (const row of r.data ?? []) {
        const t = part.find((x) => x.remoteId === row.postId);
        const values = numbers(row.metrics);
        if (t && Object.keys(values).length) await db.insert(socialMetrics).values({ targetId: t.id, values, readAt: now }).onConflictDoUpdate({ target: socialMetrics.targetId, set: { values, readAt: now } });
      }
    }
    const accounts = await db.select().from(socialAccounts).where(and(eq(socialAccounts.status, "connected"), eq(socialAccounts.hidden, false)));
    const today = now.toISOString().slice(0, 10);
    for (let i = 0; i < accounts.length; i += 25) {
      const part = accounts.slice(i, i + 25);
      const r = await zernioCall<{ data: { accountId: string | null; metrics: unknown }[] }>("/metrics/accounts", { query: { accountId: part.map((a) => a.externalId).join(","), metrics: "followers" } });
      for (const row of r.data ?? []) {
        const a = part.find((x) => x.externalId === row.accountId);
        const followers = numbers(row.metrics).followers;
        if (a && followers !== undefined) await db.insert(socialFollowers).values({ accountId: a.id, day: today, followers: Math.round(followers) }).onConflictDoUpdate({ target: [socialFollowers.accountId, socialFollowers.day], set: { followers: Math.round(followers) } });
      }
    }
  } catch (e) {
    if (!(e instanceof ServiceError)) throw e;
    off = e.status === 402 || e.status === 403 ? `Your Zernio plan does not include numbers. ${e.message}` : e.message;
  }
  await noteState(c.id, { metricsOff: off, metricsReadAt: now.toISOString() });
}

const sum = (v: Record<string, number>, keys: string[]) => keys.reduce((n, k) => n + (v[k] ?? 0), 0);
/** People who did something: the network's own total, or the parts added up. */
export const engagementOf = (v: Record<string, number>) => v.engagement ?? sum(v, ["likes", "comments", "shares", "saves", "clicks"]);
/** Networks name it differently; a post that reports several is counted once. */
export const viewsOf = (v: Record<string, number>) => v.impressions ?? v.views ?? v.reach ?? 0;

export async function metricsOf(targetIds: string[]): Promise<Map<string, Record<string, number>>> {
  if (!targetIds.length) return new Map();
  return new Map((await db.select().from(socialMetrics).where(inArray(socialMetrics.targetId, targetIds))).map((m) => [m.targetId, m.values]));
}

export async function socialReport(days: number, now: Date = new Date()) {
  const since = new Date(now.getTime() - days * DAY);
  const rows = await db
    .select({ postId: socialPosts.id, text: socialPosts.text, title: sql<string | null>`${socialPosts.options}->>'title'`, url: socialPostTargets.url, at: socialPostTargets.publishedAt, accountId: socialAccounts.id, platform: socialAccounts.platform, name: socialAccounts.name, values: socialMetrics.values })
    .from(socialPostTargets)
    .innerJoin(socialPosts, eq(socialPosts.id, socialPostTargets.postId))
    .innerJoin(socialAccounts, eq(socialAccounts.id, socialPostTargets.accountId))
    .leftJoin(socialMetrics, eq(socialMetrics.targetId, socialPostTargets.id))
    .where(and(eq(socialPostTargets.status, "published"), gte(socialPostTargets.publishedAt, since)))
    .orderBy(desc(socialPostTargets.publishedAt));
  const posts = rows.map((r) => ({ ...r, views: viewsOf(r.values ?? {}), engagement: engagementOf(r.values ?? {}), clicks: r.values?.clicks ?? 0 }));
  const followers = await db.select().from(socialFollowers).where(gte(socialFollowers.day, since.toISOString().slice(0, 10))).orderBy(socialFollowers.day);
  const accounts = await db.select().from(socialAccounts).where(and(eq(socialAccounts.hidden, false), sql`${socialAccounts.status} <> 'gone'`));
  const channels = accounts.map((a) => {
    const mine = posts.filter((p) => p.accountId === a.id);
    const counts = followers.filter((f) => f.accountId === a.id);
    return { id: a.id, platform: a.platform, name: a.name, posts: mine.length, views: mine.reduce((n, p) => n + p.views, 0), engagement: mine.reduce((n, p) => n + p.engagement, 0), followers: counts.at(-1)?.followers ?? null, gained: counts.length > 1 ? counts.at(-1)!.followers - counts[0].followers : null };
  });
  return { posts: posts.length, views: posts.reduce((n, p) => n + p.views, 0), engagement: posts.reduce((n, p) => n + p.engagement, 0), clicks: posts.reduce((n, p) => n + p.clicks, 0), channels, best: [...posts].sort((a, b) => b.engagement - a.engagement || b.views - a.views).slice(0, 10) };
}
