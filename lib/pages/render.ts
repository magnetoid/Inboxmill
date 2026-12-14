// A landing page as a whole document. The blocks are drawn as in an email; the site script puts the form in.
import { applyMerge, escapeHtml } from "@/lib/email/merge";
import { getBrand } from "@/lib/email/brand";
import { renderBlocks } from "@/lib/email/render";
import { quietZone } from "@/lib/channels/settings";
import { customerLocale } from "@/lib/i18n/server";
import { withReviews } from "@/lib/reviews/email";
import { getForm, publicForm } from "@/lib/site/forms";
import { baseUrl } from "@/lib/workspace/context";
import { formsOn, pageUrl, type LandingPage } from "./service";

/** Only our own script runs here: the page stands on the same address as the app. */
export const PAGE_CSP = "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; img-src * data:; form-action 'none'; base-uri 'none'; frame-ancestors 'none'";

async function draw(p: Pick<LandingPage, "blocks" | "styles" | "title" | "name" | "description">, head: string, end: string): Promise<string> {
  const html = await renderBlocks(await withReviews(p.blocks), { styles: p.styles, brand: await getBrand(), locale: await customerLocale(), base: await baseUrl(), zone: await quietZone() });
  const title = escapeHtml(p.title || p.name);
  const about = p.description ? `<meta name="description" content="${escapeHtml(p.description)}"><meta property="og:description" content="${escapeHtml(p.description)}">` : "";
  const tags = `<meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><meta property="og:title" content="${title}">${about}${head}`;
  // Nobody is known here: a personal field shows the words kept for when it is empty.
  return applyMerge(html, { email: "", fields: {} }, "html")
    .replace(/<!DOCTYPE[^>]*>/i, "<!DOCTYPE html>")
    .replace(/<\/head>/i, () => `${tags}</head>`)
    .replace(/<\/body>/i, () => `${end}</body>`);
}

export const pageHtml = async (p: LandingPage): Promise<string> => draw(p, `<link rel="canonical" href="${escapeHtml(await pageUrl(p.slug))}">`, `<script src="/s.js" defer></script>`);

/** The page with its forms as they are now, live or not. Nothing in it can be sent. */
export async function pagePreview(p: Pick<LandingPage, "blocks" | "styles" | "title" | "name" | "description">): Promise<string> {
  const forms = (await Promise.all(formsOn(p.blocks).map(getForm))).flatMap((f) => (f ? [publicForm(f)] : []));
  const data = JSON.stringify(forms).replace(/</g, "\\u003c");
  return draw(p, "", `<script>window.inboxmill=${data}.map(function(f){return["preview",f,document.querySelector('[data-inboxmill-form="'+f.id+'"]')]})</script><script src="/s.js" data-mode="preview"></script>`);
}
