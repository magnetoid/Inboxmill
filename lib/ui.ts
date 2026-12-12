// Small rules of the screens, without React, so they can be tested alone.

/** "Delete this? It is gone for good." becomes a heading and the line under it. */
export function splitQuestion(text: string): { title: string; body: string } {
  const parts = text.match(/^([^?]+\?)\s+([\s\S]+)$/);
  return parts ? { title: parts[1], body: parts[2] } : { title: text, body: "" };
}

type Click = { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean };
type Anchor = { href: string; target: string; download: boolean };

/** Where a click on a link takes this tab inside the app, or null when the page stays (or the browser itself will ask). */
export function leavesPage(click: Click, link: Anchor, here: string): string | null {
  if (click.button !== 0 || click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return null;
  if (link.download || (link.target && link.target !== "_self")) return null;
  const from = new URL(here);
  const to = new URL(link.href, here);
  if (to.origin !== from.origin) return null;
  if (to.pathname === from.pathname && to.search === from.search) return null;
  return to.pathname + to.search + to.hash;
}
