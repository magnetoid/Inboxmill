import { randomUUID } from "node:crypto";
import { currentWorkspace } from "@/lib/workspace/context";
import { open } from "node:fs/promises";
import { imageSizeFromFile } from "image-size/fromFile";
import { desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, media, savedBlocks, settings, socialPosts, templates } from "@/db/schema";
import { pathOf, removeFile, TooLarge, writeFile } from "./storage";
import { m } from "@/lib/i18n/translate";
import { getT } from "@/lib/i18n/server";

export type Media = typeof media.$inferSelect;
export type MediaView = { id: string; kind: string; filename: string; mime: string; size: number; width: number | null; height: number | null; alt: string; url: string };

const MB = 1024 * 1024;
// No SVG: it can carry scripts, and email programs do not show it.
const TYPES: Record<string, { kind: "image" | "video" | "document"; ext: string; max: number }> = {
  "image/jpeg": { kind: "image", ext: "jpg", max: 20 * MB },
  "image/png": { kind: "image", ext: "png", max: 20 * MB },
  "image/gif": { kind: "image", ext: "gif", max: 20 * MB },
  "image/webp": { kind: "image", ext: "webp", max: 20 * MB },
  "video/mp4": { kind: "video", ext: "mp4", max: 300 * MB },
  "video/quicktime": { kind: "video", ext: "mov", max: 300 * MB },
  "application/pdf": { kind: "document", ext: "pdf", max: 50 * MB },
};
export const ACCEPT = Object.keys(TYPES).join(",");
const NOT_ACCEPTED = m("Upload a JPG, PNG, GIF or WebP picture, an MP4 or MOV video, or a PDF.");

/** What the file really is, read from its first bytes. A name or a label can say anything. */
export function sniff(b: Buffer): string | null {
  const ascii = (from: number, to: number) => b.subarray(from, to).toString("latin1");
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (ascii(0, 8) === "\x89PNG\r\n\x1a\n") return "image/png";
  if (/^GIF8[79]a$/.test(ascii(0, 6))) return "image/gif";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  if (ascii(0, 5) === "%PDF-") return "application/pdf";
  if (ascii(4, 8) === "ftyp") {
    const brand = ascii(8, 12);
    if (brand === "qt  ") return "video/quicktime";
    if (/^(isom|iso[2-9]|mp4[12]|avc1|M4V |dash|MSNV)$/.test(brand)) return "video/mp4";
  }
  return null;
}

const cleanName = (raw: string, ext: string) => {
  const base = raw.replace(/\.[^.]*$/, "").normalize("NFKD").replace(/[^\w-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "file";
  return `${base}.${ext}`;
};

/** The public address of a file, under `base` (the workspace's base URL, from baseUrl()). */
export const mediaUrl = (m: Pick<Media, "id" | "filename">, base: string) => `${base}/m/${m.id}/${m.filename}`;
export const toView = (base: string) => (m: Media): MediaView => ({ id: m.id, kind: m.kind, filename: m.filename, mime: m.mime, size: m.size, width: m.width, height: m.height, alt: m.alt, url: mediaUrl(m, base) });

export async function saveUpload(input: { filename: string; type: string; body: ReadableStream<Uint8Array>; /** A customer's picture does not show in the library. */ origin?: "owner" | "review" }): Promise<{ ok: true; media: Media } | { ok: false; error: string }> {
  const claimed = TYPES[input.type];
  if (!claimed) return { ok: false, error: NOT_ACCEPTED };
  const id = randomUUID();
  const ws = await currentWorkspace();
  const key = `${ws.slug ? `${ws.slug}/` : ""}${id}.${claimed.ext}`;
  let size: number;
  try {
    size = await writeFile(key, input.body, claimed.max);
  } catch (e) {
    if (e instanceof TooLarge) {
      const t = await getT();
      return { ok: false, error: t("That file is too large. The limit is {mb, number} MB.", { mb: claimed.max / MB }) };
    }
    throw e;
  }
  try {
    const f = await open(pathOf(key));
    const head = Buffer.alloc(16);
    await f.read(head, 0, 16, 0).finally(() => f.close());
    const real = sniff(head);
    // A video is a video; anything else must be what it said it was.
    if (!real || TYPES[real].kind !== claimed.kind || (claimed.kind !== "video" && real !== input.type)) {
      await removeFile(key);
      return { ok: false, error: NOT_ACCEPTED };
    }
    let dims: { width: number; height: number } | null = null;
    if (claimed.kind === "image") {
      dims = await imageSizeFromFile(pathOf(key)).catch(() => null);
      if (!dims) {
        await removeFile(key);
        return { ok: false, error: m("That picture could not be read.") };
      }
    }
    const [row] = await db
      .insert(media)
      .values({ id, kind: claimed.kind, filename: cleanName(input.filename, claimed.ext), mime: real, size, width: dims?.width, height: dims?.height, storageKey: key, origin: input.origin ?? "owner" })
      .returning();
    return { ok: true, media: row };
  } catch (e) {
    await removeFile(key);
    throw e;
  }
}

export async function getMedia(id: string): Promise<Media | null> {
  const [row] = await db.select().from(media).where(eq(media.id, id));
  return row ?? null;
}

/** In the order asked for. Ids that do not exist are left out. */
export async function getMediaList(ids: string[]): Promise<Media[]> {
  if (!ids.length) return [];
  const rows = new Map((await db.select().from(media).where(inArray(media.id, ids))).map((m) => [m.id, m]));
  return ids.flatMap((id) => rows.get(id) ?? []);
}

export async function listMedia(opts: { query?: string; kind?: string; limit?: number; offset?: number } = {}): Promise<Media[]> {
  const like = opts.query?.trim() ? `%${opts.query.trim().replace(/[\\%_]/g, "\\$&")}%` : null;
  return db
    .select()
    .from(media)
    .where(sql`${media.origin} = 'owner' and ${opts.kind ? eq(media.kind, opts.kind) : sql`true`} and ${like ? or(ilike(media.filename, like), ilike(media.alt, like)) : sql`true`}`)
    .orderBy(desc(media.createdAt))
    .limit(opts.limit ?? 60)
    .offset(opts.offset ?? 0);
}

export async function setAlt(id: string, alt: string): Promise<void> {
  await db.update(media).set({ alt: alt.trim().slice(0, 500) }).where(eq(media.id, id));
}

/** Deletes a file for good. One that an email shows stays: people still open emails sent long ago. */
export async function deleteMedia(id: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const m = await getMedia(id);
  if (!m) return { ok: true };
  const part = `%/m/${m.id}/%`;
  const [used] = await db.select({ name: campaigns.name }).from(campaigns).where(sql`${campaigns.blocks}::text like ${part} or ${campaigns.html} like ${part} or ${campaigns.abTest}::text like ${part}`).limit(1);
  const t = await getT();
  if (used) return { ok: false, error: t("The email \"{name}\" shows this file, so it stays.", { name: used.name }) };
  const [layout] = await db.select({ name: templates.name }).from(templates).where(sql`${templates.blocks}::text like ${part}`).limit(1);
  if (layout) return { ok: false, error: t("The template \"{name}\" shows this file, so it stays.", { name: layout.name }) };
  const [kept] = await db.select({ name: savedBlocks.name }).from(savedBlocks).where(sql`${savedBlocks.block}::text like ${part}`).limit(1);
  if (kept) return { ok: false, error: t("The saved block \"{name}\" shows this file, so it stays.", { name: kept.name }) };
  const [logo] = await db.select({ key: settings.key }).from(settings).where(sql`${settings.key} = 'brand' and ${settings.value}::text like ${part}`).limit(1);
  if (logo) return { ok: false, error: t("This is your logo, so it stays. Choose another one in Settings first.") };
  const [post] = await db.select({ id: socialPosts.id }).from(socialPosts).where(sql`${socialPosts.mediaIds} @> ${JSON.stringify([m.id])}::jsonb and ${socialPosts.status} not in ('published', 'partial', 'failed')`).limit(1);
  if (post) return { ok: false, error: t("A social post that has not gone out yet uses this file, so it stays.") };
  await db.delete(media).where(eq(media.id, id));
  await removeFile(m.storageKey);
  return { ok: true };
}
