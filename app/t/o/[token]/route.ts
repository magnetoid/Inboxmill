import { verifyToken } from "@/lib/crypto";
import { recordOpen } from "@/lib/campaigns/events";
import { trackingBusy } from "@/lib/site/limit";

const GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

/** Open pixel. Always answers with the image, whatever the token. */
export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const t = verifyToken((await params).token);
  if (t?.k === "o") await recordOpen(t.s, req.headers.get("user-agent"), trackingBusy(req)).catch(() => {});
  return new Response(GIF, { headers: { "content-type": "image/gif", "content-length": String(GIF.length), "cache-control": "no-store, max-age=0" } });
}
