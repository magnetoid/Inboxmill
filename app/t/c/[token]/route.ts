import { verifyToken } from "@/lib/crypto";
import { recordClick } from "@/lib/campaigns/events";
import { escapeHtml } from "@/lib/email/merge";
import { customerT } from "@/lib/i18n/server";
import { trackingBusy } from "@/lib/site/limit";

const gone = async () => {
  const t = await customerT();
  return new Response(
    `<!doctype html><html lang="${t.locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(t("Link not valid"))}</title></head><body style="font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;color:#14213d;background:#f3f5f8"><p>${escapeHtml(t("This link is no longer valid."))}</p></body></html>`,
    { status: 404, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
  );
};

/** Tracked link. Only ever redirects to an address stored for that campaign. */
export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const t = verifyToken((await params).token);
  if (t?.k !== "c" || !t.l) return gone();
  const url = await recordClick(t.s, t.l, trackingBusy(req)).catch(() => null);
  if (!url) return gone();
  return new Response(null, { status: 302, headers: { location: url, "cache-control": "no-store" } });
}
