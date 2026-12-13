// A draft for each new post on the owner's blog. Only ever a draft: the owner reads it and sends it.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, settings, templates, type FeedPost } from "@/db/schema";
import { readSetting, writeSetting } from "@/lib/channels/settings";
import { customerT } from "@/lib/i18n/server";
import { isHttpUrl, type Block } from "./blocks";
import { postBlocks, readFeed } from "./feed";
import { everyBlock } from "./tree";
import { m } from "@/lib/i18n/translate";

const KEY = "posts_to_drafts";
type Kept = { on: boolean; feed: string; templateId: string | null; /** Posts that have had their turn, or were there before. */ seen: string[] };
export type PostDrafts = Omit<Kept, "seen">;
const MOST_AT_ONCE = 5;

export async function getPostDrafts(): Promise<PostDrafts> {
  const k = await readSetting<Kept>(KEY);
  return { on: !!k?.on, feed: k?.feed ?? "", templateId: k?.templateId ?? null };
}

/** Turning it on remembers what is on the blog now, so only later posts get a draft. */
export async function savePostDrafts(p: PostDrafts): Promise<{ ok: true } | { ok: false; error: string }> {
  const was = await readSetting<Kept>(KEY);
  const feed = p.feed.trim();
  if (!p.on) {
    await writeSetting(KEY, { on: false, feed: feed.slice(0, 2000), templateId: p.templateId, seen: [] });
    return { ok: true };
  }
  if (!isHttpUrl(feed)) return { ok: false, error: m("Enter a full address, starting with https://") };
  const now = await readFeed(feed, { fresh: true });
  if (!now.ok) return { ok: false, error: now.error };
  const seen = was?.on && was.feed === now.url ? was.seen : now.posts.map((x) => x.id);
  await writeSetting(KEY, { on: true, feed: now.url, templateId: p.templateId, seen });
  return { ok: true };
}

/** The template with the post where its blog posts are, or at the end. Without a template, the post alone. */
function emailOf(post: FeedPost, from: Block[], label: string): Block[] {
  const own = (b: Extract<Block, { type: "posts" }>) => postBlocks({ ...b, max: 1 }, [post]);
  const fill = (list: Block[]): Block[] => list.flatMap((b) => (b.type === "posts" ? own(b) : b.type === "columns" ? [{ ...b, columns: b.columns.map(fill) } as Block] : [b]));
  return everyBlock(from).some((b) => b.type === "posts") ? fill(from) : [...from, ...postBlocks({ id: "post", pictures: true, label, max: 1 }, [post])];
}

/** Looks at the blog and makes the drafts. Returns how many. */
export async function makePostDrafts(): Promise<number> {
  const k = await readSetting<Kept>(KEY);
  if (!k?.on) return 0;
  const feed = await readFeed(k.feed, { fresh: true });
  if (!feed.ok) return 0;
  const label = (await customerT())("Read more");
  return db.transaction(async (tx) => {
    // Read again under a lock: two rounds at once must not make two drafts of one post.
    const [row] = await tx.select().from(settings).where(eq(settings.key, KEY)).for("update");
    const now = row?.value as Kept | undefined;
    if (!now?.on || now.feed !== k.feed) return 0;
    const fresh = feed.posts.filter((p) => !now.seen.includes(p.id));
    if (!fresh.length) return 0;
    const [tpl] = now.templateId ? await tx.select().from(templates).where(eq(templates.id, now.templateId)) : [];
    // The oldest first; the others have their turn in the next rounds.
    const turn = fresh.slice(-MOST_AT_ONCE).reverse();
    for (const p of turn) await tx.insert(campaigns).values({ name: p.title.slice(0, 200), subject: p.title.slice(0, 300), previewText: p.summary.slice(0, 150), blocks: emailOf(p, (tpl?.blocks as Block[]) ?? [], label), styles: tpl?.styles ?? null });
    const had = feed.posts.filter((p) => now.seen.includes(p.id) || turn.includes(p)).map((p) => p.id);
    // A post can leave the feed and come back, so more is remembered than the feed holds.
    await tx.update(settings).set({ value: { ...now, seen: [...had, ...now.seen.filter((id) => !had.includes(id))].slice(0, 200) } }).where(eq(settings.key, KEY));
    return turn.length;
  });
}
