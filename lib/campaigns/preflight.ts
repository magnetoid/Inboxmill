// The check before sending: what stops a campaign, and what the owner should look at first.
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { testSends } from "@/db/schema";
import { getBrand } from "@/lib/email/brand";
import type { Block } from "@/lib/email/blocks";
import { feedsIn, readFeed } from "@/lib/email/feed";
import { usesAccount } from "@/lib/email/merge";
import { getHubSettings } from "@/lib/hub/settings";
import { everyBlock } from "@/lib/email/tree";
import { isPlaceholder } from "@/lib/flows/types";
import { extractLinks, prepareForRecipient } from "@/lib/email/tracking";
import { reviewCards, reviewsIn } from "@/lib/reviews/email";
import { baseUrl } from "@/lib/workspace/context";
import { probeUrl } from "@/lib/net/safe-post";
import { countCampaignRecipients } from "./audience";
import type { Finding } from "./preflight-types";
import { blocksOfB, campaignHtml, type Campaign } from "./service";
import { warmupToday } from "./timing";

export { NO_ADDRESS, findingText, type Finding } from "./preflight-types";

/** Gmail shows this much of an email and hides the rest behind a link. */
const MOST_BYTES = 102 * 1024;
/** An address that has sent this many emails is no longer new, and this many people at once is a lot for a new one. */
const KNOWN_AFTER = 1000;
const MANY = 200;

/** Every email carries the business name and postal address. The one rule that stops a campaign or a flow with emails. */
export async function hasAddress(): Promise<boolean> {
  return (await getBrand()).footer.trim().length > 0;
}

const pictures = (blocks: Block[]): number => blocks.reduce((n, b) => n + (b.type === "columns" ? b.columns.reduce((k, c) => k + pictures(c), 0) : b.type === "image" && b.src && !b.alt.trim() ? 1 : 0), 0);
/** In pasted HTML a picture with alt="" is marked as decoration on purpose; one without alt was forgotten. */
const picturesIn = (html: string): number => (html.match(/<img\b[^>]*>/gi) ?? []).filter((tag) => !/\salt\s*=/i.test(tag)).length;

/** The size of the email as it goes out: with the addresses that count clicks, the unsubscribe link and the picture that counts opens. */
export const sentBytes = (html: string, base: string): number => {
  const id = "00000000-0000-4000-8000-000000000000";
  return Buffer.byteLength(prepareForRecipient({ html, subject: "", base, contact: { email: "alex@example.com", firstName: "Alex", lastName: "Sample", fields: {} }, sendId: id, linkIds: new Map(extractLinks(html).map((u) => [u, id])) }).html);
};

/** What to fix or look at before this campaign goes out. Quick: it asks nothing of other websites. */
export async function preflight(c: Campaign): Promise<Finding[]> {
  if (c.channel !== "email") return [];
  const other = blocksOfB(c);
  const versions = [c, ...(other ? [{ ...c, blocks: other }] : [])];
  const [address, html, tested] = await Promise.all([hasAddress(), Promise.all(versions.map((v) => campaignHtml(v))), db.select({ id: testSends.id }).from(testSends).where(and(eq(testSends.campaignId, c.id), eq(testSends.ok, true))).limit(1)]);
  const base = await baseUrl();
  const out: Finding[] = [];
  if (!address) out.push({ id: "address", level: "stop" });
  if (!c.previewText.trim()) out.push({ id: "preview", level: "look" });
  const bare = c.mode === "html" ? picturesIn(c.html) : versions.reduce((n, v) => n + pictures(v.blocks), 0);
  if (bare) out.push({ id: "alt", level: "look", n: bare });
  const all = versions.flatMap((v) => (v.mode === "blocks" ? everyBlock(v.blocks) : []));
  const empty = all.filter((b) => b.type === "image" && !b.src).length;
  if (empty) out.push({ id: "empty", level: "look", n: empty });
  const placeholder = all.filter((b) => b.type === "button" && isPlaceholder(b.href)).length;
  if (placeholder) out.push({ id: "placeholder", level: "look", n: placeholder });
  const bytes = Math.max(...html.map((h) => sentBytes(h, base)));
  if (bytes > MOST_BYTES) out.push({ id: "size", level: "look", n: Math.round(bytes / 1024) });
  // A countdown that is over by the time the email goes out.
  const goes = Math.max(Date.now(), (c.requestedSendAt ?? c.scheduledAt)?.getTime() ?? 0);
  if (versions.some((v) => v.mode === "blocks" && everyBlock(v.blocks).some((b) => b.type === "countdown" && b.ends === "date" && !!b.at && Date.parse(b.at) <= goes))) out.push({ id: "countdown", level: "look" });
  if (c.mode === "blocks" && c.status === "draft" && (await Promise.all(feedsIn(versions.flatMap((v) => v.blocks)).map((f) => readFeed(f)))).some((r) => !r.ok)) out.push({ id: "feed", level: "stop" });
  const chosen = reviewsIn(versions.flatMap((v) => (v.mode === "blocks" ? v.blocks : [])));
  const withdrawn = chosen.length - (await reviewCards(chosen)).length;
  if (withdrawn) out.push({ id: "reviews", level: "look", n: withdrawn });
  if (usesAccount(...html) && !(await getHubSettings()).on) out.push({ id: "account", level: "look" });
  if (!tested.length) out.push({ id: "test", level: "look" });
  if (!c.flowId && !(await warmupToday())) {
    const people = await countCampaignRecipients(c);
    if (people > MANY) {
      const [r] = (await db.execute<{ n: number }>(sql`select count(*)::int as n from (select 1 from sends where phone is null and status in ('sent', 'complained') limit ${KNOWN_AFTER}) x`)).rows;
      if (r.n < KNOWN_AFTER) out.push({ id: "warmup", level: "look", n: people });
    }
  }
  return out;
}

const MOST_LINKS = 25;
const AT_ONCE = 5;

/**
 * The web addresses in the email that lead nowhere. Only a clear "not here" counts: many sites turn programs away,
 * and a site can be down for a minute. Links with a personal field differ per person and are not asked.
 */
export async function brokenLinks(c: Campaign): Promise<string[]> {
  if (c.channel !== "email") return [];
  const other = blocksOfB(c);
  const html = await Promise.all([c, ...(other ? [{ ...c, blocks: other }] : [])].map((v) => campaignHtml(v)));
  const urls = [...new Set(html.flatMap(extractLinks).map((u) => u.replace(/&amp;/g, "&")))].slice(0, MOST_LINKS);
  const broken: string[] = [];
  for (let i = 0; i < urls.length; i += AT_ONCE) {
    const part = urls.slice(i, i + AT_ONCE);
    const gone = await Promise.all(part.map(async (u) => (await probeUrl(u)) === "gone"));
    broken.push(...part.filter((_, k) => gone[k]));
  }
  return broken;
}

export type TestSend = { to: string; variant: string | null; ok: boolean; error: string | null; at: Date };
export async function lastTests(campaignId: string, limit = 5): Promise<TestSend[]> {
  const rows = await db.select().from(testSends).where(eq(testSends.campaignId, campaignId)).orderBy(desc(testSends.createdAt)).limit(limit);
  return rows.map((r) => ({ to: r.sentTo, variant: r.variant, ok: r.ok, error: r.error, at: r.createdAt }));
}
