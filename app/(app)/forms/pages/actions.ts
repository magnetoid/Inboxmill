"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { parsePageBlocks } from "@/lib/email/blocks";
import { themeSchema } from "@/lib/email/theme";
import { getT } from "@/lib/i18n/server";
import type { T } from "@/lib/i18n/translate";
import { pagePreview } from "@/lib/pages/render";
import { createPage, deletePage, getPage, setPageStatus, updatePage, type PagePatch } from "@/lib/pages/service";
import { requireUser } from "@/lib/session";

type Done = { ok: true } | { error: string };
const msg = (t: T, e: unknown) => (e instanceof z.ZodError ? t(e.issues[0]?.message ?? "Check the content.") : e instanceof Error ? t(e.message) : t("Something went wrong."));
/** A live page is there for everyone: changing or removing it is as much as putting it live. */
const needFor = async (id: string) => requireUser((await getPage(String(id)))?.status === "live" ? "send" : "edit");

export async function createPageAction(name: string, form: string): Promise<{ id: string } | { error: string }> {
  await requireUser("edit");
  try {
    const p = await createPage({ name: String(name ?? ""), form: form ? String(form) : undefined });
    revalidatePath("/forms");
    return { id: p.id };
  } catch (e) {
    return { error: msg(await getT(), e) };
  }
}

export async function savePageAction(id: string, patch: PagePatch): Promise<Done> {
  await needFor(id);
  try {
    await updatePage(String(id), { name: patch.name, slug: patch.slug, title: patch.title, description: patch.description, blocks: patch.blocks, styles: patch.styles });
    revalidatePath("/forms");
    return { ok: true };
  } catch (e) {
    return { error: msg(await getT(), e) };
  }
}

export async function setPageStatusAction(id: string, status: "live" | "paused"): Promise<Done> {
  await requireUser("send");
  const t = await getT();
  if (status !== "live" && status !== "paused") return { error: t("Something went wrong.") };
  const r = await setPageStatus(String(id), status);
  revalidatePath("/forms");
  revalidatePath(`/forms/pages/${id}`);
  return r.ok ? { ok: true } : { error: t(r.error) };
}

export async function deletePageAction(id: string): Promise<Done> {
  await needFor(id);
  await deletePage(String(id));
  revalidatePath("/forms");
  return { ok: true };
}

/** The page as it would be with what is in the editor now. */
export async function previewPageAction(p: { title: string; description: string; blocks: unknown; styles: unknown }): Promise<{ html: string } | { error: string }> {
  await requireUser("view");
  try {
    return { html: await pagePreview({ name: "", title: String(p.title ?? ""), description: String(p.description ?? ""), blocks: parsePageBlocks(p.blocks), styles: p.styles ? themeSchema.parse(p.styles) : null }) };
  } catch (e) {
    return { error: msg(await getT(), e) };
  }
}
