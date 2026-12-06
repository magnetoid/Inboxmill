import { verifyToken } from "@/lib/crypto";
import { recordClick } from "@/lib/campaigns/events";

const gone = () =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Link not valid</title></head><body style="font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;color:#14213d;background:#f3f5f8"><p>This link is no longer valid.</p></body></html>`,
    { status: 404, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
  );

/** Tracked link. Only ever redirects to an address stored for that campaign. */
export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const t = verifyToken((await params).token);
  if (t?.k !== "c" || !t.l) return gone();
  const url = await recordClick(t.s, t.l).catch(() => null);
  if (!url) return gone();
  return new Response(null, { status: 302, headers: { location: url, "cache-control": "no-store" } });
}
