// Products on the shop's own pages: picked for whoever looks at them, as far as they let us know them.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { visitors } from "@/db/schema";
import { customerLocale } from "@/lib/i18n/server";
import { matchProduct, productFinder, type SiteSource } from "@/lib/shop/personal";
import { cleanProduct } from "./events";
import { isOwnSite } from "./sites";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export type SitePick = { name: string; price: string; image: string | null; url: string };

/**
 * One list for each place asked about. `visitorId` comes only from a browser that agreed to be remembered. A product stands in one
 * place of the page at most. Empty lists for a page that is not on the owner's sites.
 */
export async function sitePicks(input: { url: string; visitorId?: string; about?: unknown; places: { source: SiteSource; max: number }[] }): Promise<SitePick[][]> {
  if (!(await isOwnSite(input.url))) return input.places.map(() => []);
  const visitorId = input.visitorId && UUID.test(input.visitorId) ? input.visitorId : null;
  const [known] = visitorId ? await db.select({ contactId: visitors.contactId }).from(visitors).where(eq(visitors.id, visitorId)) : [];
  const finder = productFinder(new Date(), await customerLocale());
  const who = { contactId: known?.contactId ?? null, visitorId, about: await matchProduct(cleanProduct(input.about)) };
  const used = new Set<string>();
  const out: SitePick[][] = [];
  for (const p of input.places) {
    const found = await finder.onSite(p.source, who, p.max, used);
    for (const x of found) used.add(x.id);
    out.push(found.map(({ name, price, image, url }) => ({ name, price, image, url })));
  }
  return out;
}
