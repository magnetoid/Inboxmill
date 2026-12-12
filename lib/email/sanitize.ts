import sanitizeHtml from "sanitize-html";
import { isPersonalLink } from "./merge";

const UNSUBSCRIBE = /^\{\{\s*unsubscribe_url\s*\}\}$/;
const okHref = (h: string | undefined) => !!h && (/^(https?:\/\/|mailto:|tel:)\S+$/i.test(h.trim()) || UNSUBSCRIBE.test(h.trim()) || isPersonalLink(h));
const link = (extra: Record<string, string> = {}) => (_: string, a: Record<string, string>) => {
  const { href, ...rest } = a;
  return { tagName: "a", attribs: { ...rest, ...(okHref(href) ? { href: href.trim() } : {}), ...extra } };
};
const RICH = ["p", "br", "strong", "b", "em", "i", "u", "s", "a", "ul", "ol", "li"];

/** What the visual editor may write in a text block. */
export const sanitizeRich = (html: string): string => sanitizeHtml(html, { allowedTags: RICH, allowedAttributes: { a: ["href"] }, allowedSchemes: ["http", "https", "mailto", "tel"], transformTags: { a: link() } });

/** The same, with the look of the email written into every tag: email programs ignore style sheets. */
export function styleRich(html: string, look: { color: string; accent: string; align?: string }): string {
  const text = `color:${look.color};font-size:16px;line-height:26px;${look.align ? `text-align:${look.align};` : ""}`;
  const with_ = (tagName: string, style: string) => () => ({ tagName, attribs: { style } });
  return sanitizeHtml(html, {
    allowedTags: RICH,
    allowedAttributes: { "*": ["style", "href"] },
    allowedSchemes: ["http", "https", "mailto", "tel"],
    transformTags: {
      p: with_("p", `${text}margin:0 0 16px`),
      ul: with_("ul", `${text}margin:0 0 16px;padding-left:24px`),
      ol: with_("ol", `${text}margin:0 0 16px;padding-left:24px`),
      li: with_("li", "margin:0 0 4px"),
      a: link({ style: `color:${look.accent}` }),
    },
  }).replace(/(<li[^>]*>)<p[^>]*>([\s\S]*?)<\/p>/g, "$1$2");
}

/** HTML the owner pastes as one block: looks stay, scripts, forms and frames go. */
export const sanitizeBlockHtml = (html: string): string =>
  sanitizeHtml(html, {
    allowedTags: [...RICH, "div", "span", "h1", "h2", "h3", "h4", "h5", "h6", "table", "thead", "tbody", "tfoot", "tr", "td", "th", "img", "hr", "blockquote", "center", "font", "small", "sub", "sup"],
    allowedAttributes: { "*": ["style", "align", "valign", "width", "height", "bgcolor", "cellpadding", "cellspacing", "border", "colspan", "rowspan", "role", "title"], a: ["href"], img: ["src", "alt"], font: ["color", "face", "size"] },
    allowedSchemes: ["http", "https", "mailto", "tel"],
    allowedSchemesByTag: { img: ["http", "https"] },
    transformTags: { a: link() },
  });
