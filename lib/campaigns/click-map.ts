const LINK = /(<a\b[^>]*?\bhref\s*=\s*)(["'])(.*?)\2([^>]*>)([\s\S]*?)<\/a>/gi;

/**
 * The email with a small label on every tracked link: how many of the people who got it clicked there.
 * A link that stands in the email twice is counted once, so both places show the same number.
 */
export function clickMap(html: string, people: Map<string, number>, delivered: number, tracked: Set<string>): string {
  return html.replace(LINK, (whole, start: string, q: string, href: string, rest: string, inside: string) => {
    const url = href.trim();
    if (!tracked.has(url)) return whole;
    const n = people.get(url) ?? 0;
    const share = delivered ? `${((n / delivered) * 100).toFixed(1)}%` : "0%";
    const look = `display:inline-block;margin:0 0 0 6px;padding:1px 7px;border-radius:9px;font:700 11px/16px Helvetica,Arial,sans-serif;letter-spacing:0;text-decoration:none;vertical-align:middle;white-space:nowrap;border:1px solid #ffffff;background:${n ? "#14213d" : "#6b7689"};color:#ffffff`;
    return `${start}${q}${href}${q}${rest}${inside}<span style="${look}">${share}</span></a>`;
  });
}
