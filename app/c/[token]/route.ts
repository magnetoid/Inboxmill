import { verifyToken } from "@/lib/crypto";
import { escapeHtml } from "@/lib/email/merge";
import { customerT } from "@/lib/i18n/server";
import type { T } from "@/lib/i18n/translate";
import { confirmSignup } from "@/lib/site/subscribe";

const page = (t: T, status: number, inner: string) =>
  new Response(
    `<!doctype html><html lang="${t.locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(t("Confirm your subscription"))}</title></head>` +
      `<body style="font-family:system-ui,-apple-system,'Segoe UI',sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;padding:24px;box-sizing:border-box;color:#14213d;background:#f3f5f8">` +
      `<main style="width:100%;max-width:420px;background:#fff;border-radius:16px;padding:32px;text-align:center">${inner}</main></body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
  );
const invalid = (t: T) => page(t, 404, `<p style="font-weight:600;margin:0">${escapeHtml(t("This link is no longer valid."))}</p>`);
type Ctx = { params: Promise<{ token: string }> };

/** Opening the link changes nothing, so a mail scanner that follows links cannot subscribe anyone. */
export async function GET(_req: Request, { params }: Ctx): Promise<Response> {
  const t = await customerT();
  if (verifyToken((await params).token)?.k !== "s") return invalid(t);
  return page(
    t,
    200,
    `<h1 style="font-size:22px;margin:0 0 8px">${escapeHtml(t("Confirm your subscription"))}</h1><p style="margin:0 0 20px;color:#5b6577">${escapeHtml(t("Press the button and you are on the list."))}</p>` +
      `<form method="post"><button style="font:inherit;font-weight:600;color:#fff;background:#1f44d6;border:0;border-radius:10px;padding:12px 20px;cursor:pointer">${escapeHtml(t("Yes, subscribe me"))}</button></form>`,
  );
}

export async function POST(_req: Request, { params }: Ctx): Promise<Response> {
  const r = await confirmSignup((await params).token);
  const t = await customerT();
  if (!r.ok) return invalid(t);
  return page(t, 200, `<h1 style="font-size:22px;margin:0 0 8px">${escapeHtml(t("You are subscribed."))}</h1><p style="margin:0;color:#5b6577">${escapeHtml(t("Thank you. You can close this page."))}</p>`);
}
