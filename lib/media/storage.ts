import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

export class TooLarge extends Error {}

/** Where uploaded files live. The app and the worker must both see it. */
const dir = () => path.resolve(/* turbopackIgnore: true */ process.env.MEDIA_DIR || "data/media");

/** Keys are made by the app; this stops anything else from reaching outside the folder. */
export function pathOf(key: string): string {
  // A workspace other than the default keeps its files in a folder named after it: "tea-shop/<id>.png".
  if (!/^([a-z0-9][a-z0-9-]{1,38}[a-z0-9]\/)?[a-z0-9-]+\.[a-z0-9]+$/.test(key)) throw new Error("Not a media key.");
  return path.join(dir(), key);
}

/** Writes the upload beside its final place first, so a broken upload never looks like a file. */
export async function writeFile(key: string, body: ReadableStream<Uint8Array>, max: number): Promise<number> {
  const to = pathOf(key);
  const part = `${to}.part`;
  await mkdir(path.dirname(to), { recursive: true });
  let size = 0;
  const count = new Transform({
    transform(chunk, _enc, done) {
      size += chunk.length;
      if (size > max) done(new TooLarge());
      else done(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(body as import("node:stream/web").ReadableStream), count, createWriteStream(part));
    await rename(part, to);
  } catch (e) {
    await rm(part, { force: true });
    throw e;
  }
  return size;
}

export const fileSize = async (key: string): Promise<number | null> => (await stat(pathOf(key)).catch(() => null))?.size ?? null;
export const readFile = (key: string, range?: { start: number; end: number }): ReadableStream => Readable.toWeb(createReadStream(pathOf(key), range)) as ReadableStream;
export const removeFile = (key: string): Promise<void> => rm(pathOf(key), { force: true });
