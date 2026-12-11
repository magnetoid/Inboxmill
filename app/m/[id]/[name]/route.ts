import { z } from "zod";
import { getMedia } from "@/lib/media/service";
import { fileSize, readFile } from "@/lib/media/storage";

/** An uploaded file, for anyone with its address: emails and social networks fetch it without signing in. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string; name: string }> }): Promise<Response> {
  const { id } = await params;
  const m = z.uuid().safeParse(id).success ? await getMedia(id) : null;
  const size = m ? await fileSize(m.storageKey) : null;
  if (!m || size === null) return new Response("Not found", { status: 404 });
  const headers: Record<string, string> = {
    "content-type": m.mime,
    "cache-control": "public, max-age=31536000, immutable",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
    "accept-ranges": "bytes",
  };
  // Videos are fetched a piece at a time.
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") ?? "");
  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start > end) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
    return new Response(readFile(m.storageKey, { start, end }), { status: 206, headers: { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(end - start + 1) } });
  }
  return new Response(readFile(m.storageKey), { headers: { ...headers, "content-length": String(size) } });
}
