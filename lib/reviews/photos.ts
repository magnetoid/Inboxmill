// Pictures customers send. Drawn again before they are kept: a phone writes into a picture where and when it was taken.
import sharp from "sharp";
import { saveUpload, sniff } from "@/lib/media/service";
import { PHOTO_MB } from "./types";

const SIDE = 1600;
const PIXELS = 60_000_000;

/** The id in media, or null when it is not a picture we can read. */
export async function savePhoto(file: Buffer): Promise<string | null> {
  if (file.length > PHOTO_MB * 1024 * 1024 || !["image/jpeg", "image/png", "image/webp"].includes(sniff(file) ?? "")) return null;
  const jpeg = await sharp(file, { limitInputPixels: PIXELS, failOn: "error" })
    .rotate()
    .resize(SIDE, SIDE, { fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 82 })
    .toBuffer()
    .catch(() => null);
  if (!jpeg) return null;
  const r = await saveUpload({ filename: "review.jpg", type: "image/jpeg", body: new Blob([new Uint8Array(jpeg)]).stream(), origin: "review" });
  return r.ok ? r.media.id : null;
}
