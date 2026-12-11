// What each network accepts. Used by the composer in the browser too, so nothing here may touch the database.
import type { SocialOptions } from "@/db/schema/social";
import { makeT, type T } from "@/lib/i18n/translate";

export type Platform = {
  label: string;
  chars: number;
  /** Most files in one post. */
  media: number;
  needsMedia?: boolean;
  /** Only a video will do. */
  videoOnly?: boolean;
  /** PDF files. */
  documents?: boolean;
  firstComment?: boolean;
  story?: boolean;
  title?: boolean;
  /** How the owner connects it: a login at the network, or values typed here. */
  connect: "login" | "bluesky" | "telegram";
};

export const PLATFORMS: Record<string, Platform> = {
  instagram: { label: "Instagram", chars: 2200, media: 10, needsMedia: true, firstComment: true, story: true, connect: "login" },
  facebook: { label: "Facebook", chars: 63206, media: 10, firstComment: true, story: true, connect: "login" },
  linkedin: { label: "LinkedIn", chars: 3000, media: 9, documents: true, firstComment: true, connect: "login" },
  twitter: { label: "X", chars: 280, media: 4, connect: "login" },
  threads: { label: "Threads", chars: 500, media: 10, firstComment: true, connect: "login" },
  tiktok: { label: "TikTok", chars: 2200, media: 35, needsMedia: true, connect: "login" },
  youtube: { label: "YouTube", chars: 5000, media: 1, needsMedia: true, videoOnly: true, firstComment: true, title: true, connect: "login" },
  pinterest: { label: "Pinterest", chars: 500, media: 1, needsMedia: true, title: true, connect: "login" },
  googlebusiness: { label: "Google Business", chars: 1500, media: 1, connect: "login" },
  bluesky: { label: "Bluesky", chars: 300, media: 4, connect: "bluesky" },
  telegram: { label: "Telegram", chars: 4096, media: 10, connect: "telegram" },
};
export const platformLabel = (p: string) => PLATFORMS[p]?.label ?? p;

/** The text as this network shows it. Pinterest has a field of its own for the link. */
export const fullText = (platform: string, text: string, link: string) => (link && platform !== "pinterest" ? [text.trim(), link].filter(Boolean).join("\n\n") : text.trim());

const graphemes = (s: string) => [...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(s)].length;
/** X counts every link as 23 characters and an emoji as 2. */
export function countChars(platform: string, text: string): number {
  if (platform === "bluesky") return graphemes(text);
  if (platform !== "twitter") return text.length;
  let links = 0;
  const rest = text.replace(/https?:\/\/\S+/g, () => (links++, ""));
  let n = links * 23;
  for (const { segment } of new Intl.Segmenter("en", { granularity: "grapheme" }).segment(rest)) n += /\p{Extended_Pictographic}/u.test(segment) ? 2 : [...segment].length;
  return n;
}

type Draft = { text: string; link: string; options: SocialOptions; media: { kind: string }[]; targets: { platform: string; textOverride?: string | null }[] };

const english = makeT("en", {});

/** Everything that would stop the post, in plain words. Empty when it can go out. `t` gives them in the reader's language. */
export function problems(d: Draft, t: T = english): string[] {
  const out: string[] = [];
  if (!d.targets.length) out.push(t("Choose at least one channel."));
  if (d.link && !/^https?:\/\/[^\s/]+\.[^\s]+$/.test(d.link)) out.push(t("The link must start with http:// or https://."));
  const videos = d.media.filter((m) => m.kind === "video").length;
  const docs = d.media.filter((m) => m.kind === "document").length;
  for (const target of d.targets) {
    const p = PLATFORMS[target.platform];
    if (!p) {
      out.push(t("Inboxmill cannot post to {platform}.", { platform: target.platform }));
      continue;
    }
    const label = p.label;
    const story = !!d.options.story && !!p.story;
    const text = fullText(target.platform, target.textOverride ?? d.text, d.link);
    const n = countChars(target.platform, text);
    if (!text && !d.media.length) out.push(t("{label}: write something or add a picture.", { label }));
    if (n > p.chars) out.push(t("{label}: the text is {n} characters too long.", { label, n: n - p.chars }));
    if ((p.needsMedia || story) && !d.media.length) out.push(p.videoOnly ? t("{label}: add a video.", { label }) : t("{label}: add a picture or video.", { label }));
    else if (p.videoOnly && videos !== d.media.length) out.push(t("{label}: only a video can be posted.", { label }));
    if (d.media.length > (story ? 1 : p.media)) out.push(t("{label}: at most {n, plural, one {# file} other {# files}}.", { label, n: story ? 1 : p.media }));
    if (docs && !p.documents) out.push(t("{label}: a PDF cannot be posted.", { label }));
    if (docs && p.documents && d.media.length > 1) out.push(t("{label}: a PDF goes alone.", { label }));
    if (p.title && !d.options.title?.trim() && target.platform === "youtube") out.push(t("{label}: give the video a title.", { label }));
  }
  return [...new Set(out)];
}
