// What the owner chose about measuring: UTM tags on links, and how long after a click (or open) an order still counts.
import { z } from "zod";
import { readSetting, writeSetting } from "@/lib/channels/settings";
import { m } from "@/lib/i18n/translate";

const word = z.string().trim().regex(/^[\p{L}\p{N}_.-]{1,50}$/u);
const schema = z.object({
  utm: z.boolean().default(true),
  source: word.default("inboxmill"),
  medium: word.default("email"),
  /** An order counts for the email the buyer clicked in at most this many days before. */
  clickDays: z.number().int().min(1).max(30).default(5),
  /** Without a click, an open counts for this many days. 0: opens never count. */
  openDays: z.number().int().min(0).max(5).default(0),
});
export type Tracking = z.infer<typeof schema>;

export async function tracking(): Promise<Tracking> {
  return schema.safeParse((await readSetting("tracking")) ?? {}).data ?? schema.parse({});
}

/** Counts for orders that come in from now on. Orders already credited stay where they are. */
export async function saveTracking(raw: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
  const t = schema.safeParse(raw);
  if (!t.success) return { ok: false, error: m("Check the settings: source and medium are one word each, clicks count for 1 to 30 days, opens for 0 to 5.") };
  await writeSetting("tracking", t.data);
  return { ok: true };
}

const slug = (name: string) =>
  name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/, "");

/** A link with its own tags keeps them, and one that is signed would stop working with anything added. */
const LEAVE = /[?&](utm_[^=&]*|sig|signature|token|x-amz-[^=&]*|x-goog-[^=&]*)=/i;

/** Adds the UTM tags by hand at the end: the owner's own query arrives exactly as written. */
export function withUtm(url: string, campaign: string, t: Tracking): string {
  if (!t.utm || LEAVE.test(url)) return url;
  const at = url.indexOf("#");
  const base = at < 0 ? url : url.slice(0, at);
  const tags = [["utm_source", t.source], ["utm_medium", t.medium], ["utm_campaign", slug(campaign)]].filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v)}`);
  return `${base}${base.includes("?") ? (/[?&]$/.test(base) ? "" : "&") : "?"}${tags.join("&")}${at < 0 ? "" : url.slice(at)}`;
}
