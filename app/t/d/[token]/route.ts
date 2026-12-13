import { drawCountdown } from "@/lib/countdown/draw";
import { readCountdown } from "@/lib/countdown/link";

/** The countdown picture of an email, drawn at the moment it is opened. Only for addresses we made. */
export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const c = readCountdown((await params).token);
  if (!c) return new Response("Not found", { status: 404 });
  const gif = drawCountdown({ left: c.at.getTime() - Date.now(), background: c.background, ink: c.ink, locale: c.locale });
  return new Response(gif, { headers: { "content-type": "image/gif", "content-length": String(gif.length), "cache-control": "no-store, no-cache, max-age=0, must-revalidate", expires: "0" } });
}
