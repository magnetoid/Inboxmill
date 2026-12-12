import "server-only";
import type { Metadata } from "next";
import { getT } from "@/lib/i18n/server";
import { currentUser } from "@/lib/session";

/** For a page's `generateMetadata`: its name in the browser tab. Wrap the text in m(). */
export const titled = (title: string) => async (): Promise<Metadata> => ({ title: (await getT())(title) });

/**
 * For a page about one thing: that thing's own name, or `title` when it has none.
 * The name is only looked up for someone who belongs here: a title is made apart from the page, which does its own check.
 */
export const titledBy =
  (title: string, name: (id: string) => Promise<string | null | undefined>) =>
  async ({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> => {
    const { id } = await params;
    const own = (await currentUser()) ? await name(id).catch(() => null) : null;
    return { title: own || (await getT())(title) };
  };
