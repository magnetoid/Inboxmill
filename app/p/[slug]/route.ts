import { getSessionCookie } from "better-auth/cookies";
import { escapeHtml } from "@/lib/email/merge";
import { customerT } from "@/lib/i18n/server";
import { PAGE_CSP, pageHtml } from "@/lib/pages/render";
import { countView, livePage } from "@/lib/pages/service";

export const dynamic = "force-dynamic";

const headers = { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache", "content-security-policy": PAGE_CSP, "x-content-type-options": "nosniff", "referrer-policy": "strict-origin-when-cross-origin" };
const ROBOT = /bot|crawl|spider|slurp|preview|facebookexternalhit|whatsapp|curl|wget|monitor/i;

/** A landing page. Only a live one is there for anybody. */
export async function GET(req: Request, { params }: { params: Promise<{ slug: string }> }): Promise<Response> {
  const page = await livePage((await params).slug);
  if (!page) {
    const t = await customerT();
    const words = escapeHtml(t("This page is not here."));
    return new Response(`<!DOCTYPE html><html lang="${t.locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${words}</title></head><body style="margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,sans-serif;color:#14213d;background:#f3f5f8"><p>${words}</p></body></html>`, { status: 404, headers });
  }
  // Robots, pages fetched ahead of time and the owner's own visits say nothing about how the page does.
  const ahead = /prefetch|prerender/i.test(`${req.headers.get("sec-purpose") ?? ""} ${req.headers.get("purpose") ?? ""}`);
  if (!ahead && !ROBOT.test(req.headers.get("user-agent") ?? "bot") && !getSessionCookie(req)) await countView(page.id).catch(() => {});
  return new Response(await pageHtml(page), { headers });
}
