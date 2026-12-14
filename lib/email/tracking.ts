import { signToken } from "@/lib/crypto";
import { applyMerge, escapeHtml, type MergeContact } from "./merge";
import { htmlToText } from "./render";
import { fillSurveyLinks } from "./survey-links";
import { makeT, type T } from "@/lib/i18n/translate";

export type { MergeContact };

/** English, for when no translator is given. */
const ENGLISH = makeT("en", {});

const HREF = /(<a\b[^>]*?\bhref\s*=\s*)(["'])(.*?)\2/gi;

/** Unique http(s) hrefs in the order they appear. Links holding a personal field differ per person and are not tracked. */
export function extractLinks(html: string): string[] {
  const seen = new Set<string>();
  for (const m of html.matchAll(HREF)) {
    const href = m[3].trim();
    if (/^https?:\/\//i.test(href) && !href.includes("{{")) seen.add(href);
  }
  return [...seen];
}

function beforeBodyEnd(html: string, add: string) {
  const i = html.search(/<\/body>/i);
  return i === -1 ? html + add : html.slice(0, i) + add + html.slice(i);
}

/** Personalises one email and adds tracking, the unsubscribe link and one-click headers. */
export function prepareForRecipient(args: {
  html: string;
  subject: string;
  contact: MergeContact;
  sendId: string;
  linkIds: Map<string, string>;
  /** The workspace's base URL (baseUrl()): tracking and unsubscribe links point there. */
  base: string;
  /** The words added under the email, in the customer language (`await customerT()`, once per campaign). English when left out. */
  t?: T;
  /** About an order, not advertising: there is nothing to unsubscribe from. */
  transactional?: boolean;
}): { html: string; text: string; subject: string; headers: Record<string, string> } {
  const app = args.base;
  const unsubToken = signToken({ k: "u", s: args.sendId });
  const unsubUrl = `${app}/u/${unsubToken}`;

  let html = args.html;
  const hasUnsub = /\{\{\s*unsubscribe_url\s*\}\}/.test(html);
  html = html.replace(/\{\{\s*unsubscribe_url\s*\}\}/g, unsubUrl);

  // Rewrite tracked links before merging, so the stored link URLs match what is in the campaign.
  html = html.replace(HREF, (whole, start: string, q: string, href: string) => {
    const linkId = args.linkIds.get(href.trim());
    if (!linkId) return whole;
    return `${start}${q}${app}/t/c/${signToken({ k: "c", s: args.sendId, l: linkId })}${q}`;
  });

  html = fillSurveyLinks(html, (block, answer) => `${app}/q/${signToken({ k: "q", s: args.sendId, l: `${block}.${answer}` })}`);
  html = applyMerge(html, args.contact, "html");

  if (!hasUnsub && !args.transactional) {
    const t = args.t ?? ENGLISH;
    html = beforeBodyEnd(
      html,
      `<p style="font-family:Helvetica,Arial,sans-serif;font-size:12px;line-height:18px;color:#6b7689;text-align:center;margin:16px 0">${escapeHtml(t("You get this email because you subscribed."))} <a href="${unsubUrl}" style="color:#6b7689">${escapeHtml(t("Unsubscribe"))}</a></p>`,
    );
  }
  const text = htmlToText(html);
  html = beforeBodyEnd(html, `<img src="${app}/t/o/${signToken({ k: "o", s: args.sendId })}" width="1" height="1" alt="" style="display:block;border:0;width:1px;height:1px">`);

  return {
    html,
    text,
    subject: applyMerge(args.subject, args.contact, "none"),
    headers: args.transactional ? {} : { "List-Unsubscribe": `<${app}/api/unsubscribe/${unsubToken}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  };
}
