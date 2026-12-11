// What each network accepts. Used by the composer in the browser too, so nothing here may touch the database.
import type { SocialOptions } from "@/db/schema/social";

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

/** Everything that would stop the post, in plain words. Empty when it can go out. */
export function problems(d: Draft): string[] {
  const out: string[] = [];
  if (!d.targets.length) out.push("Choose at least one channel.");
  if (d.link && !/^https?:\/\/[^\s/]+\.[^\s]+$/.test(d.link)) out.push("The link must start with http:// or https://.");
  const videos = d.media.filter((m) => m.kind === "video").length;
  const docs = d.media.filter((m) => m.kind === "document").length;
  for (const t of d.targets) {
    const p = PLATFORMS[t.platform];
    if (!p) {
      out.push(`Inboxmill cannot post to ${t.platform}.`);
      continue;
    }
    const story = !!d.options.story && !!p.story;
    const text = fullText(t.platform, t.textOverride ?? d.text, d.link);
    const n = countChars(t.platform, text);
    if (!text && !d.media.length) out.push(`${p.label}: write something or add a picture.`);
    if (n > p.chars) out.push(`${p.label}: the text is ${n - p.chars} characters too long.`);
    if ((p.needsMedia || story) && !d.media.length) out.push(`${p.label}: add a ${p.videoOnly ? "video" : "picture or video"}.`);
    else if (p.videoOnly && videos !== d.media.length) out.push(`${p.label}: only a video can be posted.`);
    if (d.media.length > (story ? 1 : p.media)) out.push(`${p.label}: at most ${story ? 1 : p.media} ${p.media === 1 || story ? "file" : "files"}.`);
    if (docs && !p.documents) out.push(`${p.label}: a PDF cannot be posted.`);
    if (docs && p.documents && d.media.length > 1) out.push(`${p.label}: a PDF goes alone.`);
    if (p.title && !d.options.title?.trim() && t.platform === "youtube") out.push(`${p.label}: give the video a title.`);
  }
  return [...new Set(out)];
}
