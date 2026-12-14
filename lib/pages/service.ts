// Landing pages: one page for signing up, on this app's own address. Made of the same blocks as emails.
import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { forms, landingPages } from "@/db/schema";
import { parsePageBlocks, type Block } from "@/lib/email/blocks";
import { everyBlock } from "@/lib/email/tree";
import { themeSchema, type ThemePatch } from "@/lib/email/theme";
import { customerT } from "@/lib/i18n/server";
import { m } from "@/lib/i18n/translate";
import { createForm, defaultContent } from "@/lib/site/forms";
import { baseUrl } from "@/lib/workspace/context";

export type PageStatus = "draft" | "live" | "paused";
export type LandingPage = Omit<typeof landingPages.$inferSelect, "blocks" | "styles" | "status"> & { blocks: Block[]; styles: ThemePatch | null; status: PageStatus };
export const PAGE_GONE = m("This page no longer exists.");
const MAX_PAGES = 200;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const shown = (r: typeof landingPages.$inferSelect) => r as unknown as LandingPage;

/** A name as the end of a web address: "Čajevi & šolje" becomes "cajevi-solje". */
export const slugOf = (name: string): string =>
  name
    .replace(/[đĐ]/g, "dj")
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
const slug = z.string().trim().toLowerCase().regex(/^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/, m("Use small letters, numbers and - only for the address."));

export const listPages = async (): Promise<LandingPage[]> => (await db.select().from(landingPages).orderBy(desc(landingPages.createdAt), landingPages.id)).map(shown);
export async function getPage(id: string): Promise<LandingPage | null> {
  if (!UUID.test(id)) return null;
  const [r] = await db.select().from(landingPages).where(eq(landingPages.id, id));
  return r ? shown(r) : null;
}
export async function livePage(address: string): Promise<LandingPage | null> {
  const [r] = await db.select().from(landingPages).where(and(eq(landingPages.slug, address), eq(landingPages.status, "live")));
  return r ? shown(r) : null;
}
export const pageUrl = async (address: string): Promise<string> => `${await baseUrl()}/p/${address}`;

/** A new draft with a few words and a form. `form`: one of the embedded forms, or nothing to make a new one. */
export async function createPage(input: { name: string; form?: string }): Promise<LandingPage> {
  const name = input.name.trim().slice(0, 120);
  if (!name) throw new Error(m("Give the page a name."));
  if ((await db.$count(landingPages)) >= MAX_PAGES) throw new Error(m("That is too many landing pages. Delete one you no longer need."));
  const [given] = input.form && UUID.test(input.form) ? await db.select({ id: forms.id }).from(forms).where(and(eq(forms.id, input.form), eq(forms.kind, "embedded"))) : [];
  if (input.form && !given) throw new Error(m("Choose a form that stands on the page itself."));
  const form = given ?? (await createForm({ name, kind: "embedded" }));
  const tc = await customerT();
  const words = defaultContent();
  const id = () => randomUUID().slice(0, 8);
  const blocks = parsePageBlocks([
    { id: id(), type: "heading", text: tc(words.heading), align: "center" },
    { id: id(), type: "text", text: tc(words.text), style: { align: "center" } },
    { id: id(), type: "form", form: form.id },
  ]);
  const wish = slugOf(name) || "page";
  for (let n = 1; ; n++) {
    const address = n === 1 ? wish : `${wish.slice(0, 55).replace(/-+$/, "")}-${n}`;
    const [made] = await db.insert(landingPages).values({ name, slug: address, title: name, blocks }).onConflictDoNothing({ target: landingPages.slug }).returning();
    if (made) return shown(made);
  }
}

export type PagePatch = { name?: string; slug?: string; title?: string; description?: string; blocks?: unknown; styles?: unknown };
/** Changes a page. One that is live must still be fit to be live afterwards. */
export async function updatePage(id: string, patch: PagePatch): Promise<LandingPage> {
  const now = await getPage(id);
  if (!now) throw new Error(PAGE_GONE);
  const set: Partial<typeof landingPages.$inferInsert> = {};
  if (patch.name !== undefined) {
    set.name = String(patch.name).trim().slice(0, 120);
    if (!set.name) throw new Error(m("Give the page a name."));
  }
  if (patch.slug !== undefined) {
    set.slug = slug.parse(patch.slug);
    const [other] = await db.select({ id: landingPages.id }).from(landingPages).where(and(eq(landingPages.slug, set.slug), ne(landingPages.id, now.id)));
    if (other) throw new Error(m("Another page has this address."));
  }
  if (patch.title !== undefined) set.title = String(patch.title).trim().slice(0, 120);
  if (patch.description !== undefined) set.description = String(patch.description).trim().slice(0, 300);
  if (patch.blocks !== undefined) set.blocks = parsePageBlocks(patch.blocks);
  if (patch.styles !== undefined) set.styles = patch.styles === null ? null : (themeSchema.parse(patch.styles) as Record<string, string>);
  if (now.status === "live" && set.blocks) {
    const why = await notReady(set.blocks as Block[]);
    if (why) throw new Error(why);
  }
  if (!Object.keys(set).length) return now;
  const [r] = await db.update(landingPages).set({ ...set, updatedAt: new Date() }).where(eq(landingPages.id, now.id)).returning();
  return shown(r);
}

export const formsOn = (blocks: Block[]): string[] => [...new Set(everyBlock(blocks).flatMap((b) => (b.type === "form" ? [b.form] : [])))];
/** Why a page cannot be live, or null. */
export async function notReady(blocks: Block[]): Promise<string | null> {
  if (!blocks.length) return m("The page is empty.");
  const ids = formsOn(blocks);
  const live = ids.length ? await db.$count(forms, and(inArray(forms.id, ids), eq(forms.kind, "embedded"), eq(forms.status, "live"))) : 0;
  return live < ids.length ? m("Put the form on this page live first.") : null;
}

export async function setPageStatus(id: string, status: "live" | "paused"): Promise<{ ok: true } | { ok: false; error: string }> {
  const p = await getPage(id);
  if (!p) return { ok: false, error: PAGE_GONE };
  const why = status === "live" ? await notReady(p.blocks) : null;
  if (why) return { ok: false, error: why };
  await db.update(landingPages).set({ status, updatedAt: new Date() }).where(eq(landingPages.id, p.id));
  return { ok: true };
}

export async function deletePage(id: string): Promise<void> {
  if (UUID.test(id)) await db.delete(landingPages).where(eq(landingPages.id, id));
}

export const countView = (id: string) => db.update(landingPages).set({ views: sql`${landingPages.views} + 1` }).where(eq(landingPages.id, id));
/** A signup came from this address: when it is one of our pages, the page counts it. */
export async function countSignup(url: string | undefined): Promise<void> {
  const at = `${await baseUrl()}/p/`;
  const address = url?.startsWith(at) ? slug.safeParse(url.slice(at.length).split(/[?#/]/)[0]) : null;
  if (address?.success) await db.update(landingPages).set({ signups: sql`${landingPages.signups} + 1` }).where(and(eq(landingPages.slug, address.data), eq(landingPages.status, "live")));
}
