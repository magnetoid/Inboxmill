// The newest posts of a blog, read from its RSS or Atom feed. What comes from there is somebody else's text: it becomes plain words,
// links and pictures on the web, and never a personal field.
import { DomUtils, parseDocument } from "htmlparser2";
import type { FeedPost } from "@/db/schema";
import { NO_POSTS } from "@/lib/campaigns/preflight-types";
import { getText } from "@/lib/net/safe-post";
import { m } from "@/lib/i18n/translate";
import type { Block, Leaf } from "./blocks";
import { escapeHtml } from "./merge";
import { everyBlock } from "./tree";

export { NO_POSTS };
type Node = ReturnType<typeof parseDocument>["children"][number];
type Element = Extract<Node, { attribs: Record<string, string> }>;
const MOST = 20;
const WORDS = 200;

const isTag = (n: Node): n is Element => "attribs" in n;
const named = (n: Element, ...names: string[]): Element[] => (n.children as Node[]).filter((c): c is Element => isTag(c) && names.includes(c.name.toLowerCase()));
/** Words without tags, scripts and double spaces. A feed often holds HTML written as text. */
function words(html: string, most: number): string {
  const doc = parseDocument(html);
  for (const x of DomUtils.findAll((n) => ["script", "style", "iframe", "noscript"].includes(n.name), doc.children)) DomUtils.removeElement(x);
  const s = DomUtils.textContent(doc).replace(/\{(?=\{)/g, "{ ").replace(/\s+/g, " ").trim();
  if (s.length <= most) return s;
  return `${s.slice(0, most - 1).replace(/\s+\S*$/, "")}…`;
}
const raw = (n: Element | undefined) => (n ? DomUtils.textContent(n) : "");
function web(address: string | undefined, base: string): string | undefined {
  if (!address?.trim()) return undefined;
  try {
    const u = new URL(address.trim(), base);
    const s = u.toString();
    return (u.protocol === "https:" || u.protocol === "http:") && !s.includes("{{") && s.length <= 2000 ? s : undefined;
  } catch {
    return undefined;
  }
}

function pictureOf(item: Element, html: string, base: string): string | undefined {
  const media = [...named(item, "media:content", "media:thumbnail"), ...named(item, "media:group").flatMap((g) => named(g, "media:content", "media:thumbnail"))];
  const given = media.find((x) => x.name.toLowerCase() === "media:thumbnail" || x.attribs.medium === "image" || /^image\//.test(x.attribs.type ?? "") || /\.(jpe?g|png|gif|webp)(\?|$)/i.test(x.attribs.url ?? ""));
  const enclosed = [...named(item, "enclosure"), ...named(item, "link").filter((l) => l.attribs.rel === "enclosure")].find((x) => /^image\//.test(x.attribs.type ?? ""));
  const inside = DomUtils.findOne((n) => n.name === "img" && !!n.attribs.src && n.attribs.width !== "1", parseDocument(html).children);
  return web(given?.attribs.url, base) ?? web(enclosed?.attribs.url ?? enclosed?.attribs.href, base) ?? web(inside?.attribs.src, base);
}

/** The posts in a feed, newest first as the blog gives them, or null for something that is not a feed. */
export function parseFeed(xml: string, base: string): { title: string; posts: FeedPost[] } | null {
  const doc = parseDocument(xml, { xmlMode: true, decodeEntities: true });
  const root = DomUtils.findOne((n) => ["rss", "feed", "rdf:rdf"].includes(n.name.toLowerCase()), doc.children, true) as Element | null;
  if (!root) return null;
  const channel = named(root, "channel")[0] ?? root;
  const items = [...named(channel, "item", "entry"), ...(channel === root ? [] : named(root, "item"))];
  const posts: FeedPost[] = [];
  for (const item of items.slice(0, 100)) {
    const links = named(item, "link");
    const url = web(links.find((l) => l.attribs.href && (l.attribs.rel ?? "alternate") === "alternate")?.attribs.href ?? raw(links.find((l) => !l.attribs.href)), base);
    const title = words(raw(named(item, "title")[0]), 300);
    if (!url || !title) continue;
    const short = raw(named(item, "description", "summary")[0]);
    const long = raw(named(item, "content:encoded", "content")[0]);
    const when = Date.parse(raw(named(item, "pubdate", "published", "updated", "dc:date")[0]));
    const image = pictureOf(item, `${short}${long}`, base);
    posts.push({ id: raw(named(item, "guid", "id")[0]).trim().slice(0, 500) || url, title, url, summary: words(short || long, WORDS), ...(image ? { image } : {}), ...(Number.isNaN(when) ? {} : { at: new Date(when).toISOString() }) });
    if (posts.length === MOST) break;
  }
  return { title: words(raw(named(channel, "title")[0]), 200), posts };
}

export type Feed = { ok: true; /** Where the feed really is. */ url: string; title: string; posts: FeedPost[] } | { ok: false; error: string };
const NO_FEED = m("There is no blog feed at that address. Look for a link named RSS on your blog.");

async function read(address: string): Promise<Feed> {
  let got = await getText(address);
  if (!got.ok) return got;
  let feed = parseFeed(got.text, got.url);
  if (!feed) {
    // The blog's own page: most say where their feed is.
    const doc = parseDocument(got.text);
    const link = DomUtils.findOne((n) => n.name === "link" && /^application\/(rss|atom)\+xml/i.test(n.attribs.type ?? "") && !!n.attribs.href, doc.children);
    const at = web(link?.attribs.href, got.url);
    if (!at) return { ok: false, error: NO_FEED };
    got = await getText(at);
    if (!got.ok) return got;
    feed = parseFeed(got.text, got.url);
  }
  if (!feed) return { ok: false, error: NO_FEED };
  if (!feed.posts.length) return { ok: false, error: m("That blog has no posts yet.") };
  return { ok: true, url: got.url, ...feed };
}

const KEEP_MS = 15 * 60_000;
const FAILED_MS = 60_000;
const known = new Map<string, { until: number; feed: Promise<Feed> }>();
/** Reads a blog, at most once in a quarter of an hour. `fresh` asks again now. */
export function readFeed(address: string, opts: { fresh?: boolean } = {}): Promise<Feed> {
  const hit = known.get(address);
  if (hit && hit.until > Date.now() && !opts.fresh) return hit.feed;
  const feed = read(address).catch((): Feed => ({ ok: false, error: NO_FEED }));
  if (known.size >= 200) known.clear();
  const entry = { until: Date.now() + KEEP_MS, feed };
  known.set(address, entry);
  void feed.then((f) => {
    if (!f.ok) entry.until = Date.now() + FAILED_MS;
  });
  return feed;
}
/** For tests. */
export const forgetFeeds = () => known.clear();

type Posts = Extract<Leaf, { type: "posts" }>;
/** The addresses of the blogs these blocks show. */
export const feedsIn = (blocks: Block[]): string[] => [...new Set(everyBlock(blocks).flatMap((b) => (b.type === "posts" ? [b.feed] : [])))];

/** Posts as ordinary blocks: a picture, the title and a few words, and a button. */
export function postBlocks(b: Pick<Posts, "id" | "pictures" | "label" | "style" | "max">, posts: FeedPost[]): Leaf[] {
  return posts.slice(0, b.max).flatMap((p, i): Leaf[] => [
    ...(b.pictures && p.image ? [{ id: `${b.id}-${i}p`, type: "image" as const, src: p.image, alt: "", href: p.url, style: b.style }] : []),
    { id: `${b.id}-${i}t`, type: "text", text: `${p.title}\n\n${p.summary}`, html: `<p><a href="${escapeHtml(p.url)}"><strong>${escapeHtml(p.title)}</strong></a></p>${p.summary ? `<p>${escapeHtml(p.summary)}</p>` : ""}`, style: b.style },
    ...(b.label ? [{ id: `${b.id}-${i}b`, type: "button" as const, label: b.label, href: p.url, style: b.style?.align ? { align: b.style.align } : undefined }] : []),
  ]);
}

/**
 * The blocks with the posts in them. A campaign that was sent, scheduled or asked for shows the ones kept then (`c.posts`); a draft and a
 * flow's email show the newest. A blog that cannot be read leaves nothing behind in a draft or a flow, and stops a campaign.
 */
export async function withPosts(blocks: Block[], c: { status?: string; flowId?: string | null; posts?: Record<string, FeedPost[]> | null }): Promise<Block[]> {
  const feeds = feedsIn(blocks);
  if (!feeds.length) return blocks;
  const found = new Map<string, FeedPost[]>();
  for (const feed of feeds) {
    const kept = c.status && c.status !== "draft" && !c.flowId ? c.posts?.[feed] : undefined;
    if (kept) found.set(feed, kept);
    else {
      const r = await readFeed(feed);
      if (!r.ok && c.status && c.status !== "draft" && !c.flowId) throw new Error(NO_POSTS);
      found.set(feed, r.ok ? r.posts : []);
    }
  }
  const fill = (list: Block[]): Block[] => list.flatMap((b) => (b.type === "posts" ? postBlocks(b, found.get(b.feed) ?? []) : b.type === "columns" ? [{ ...b, columns: b.columns.map((x) => fill(x) as Leaf[]) } as Block] : [b]));
  return fill(blocks);
}
