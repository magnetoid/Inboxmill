"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { deleteMedia, listMedia, setAlt, toView, type MediaView } from "@/lib/media/service";
import { baseUrl } from "@/lib/workspace/context";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n/server";

export async function listMediaAction(query: string, kind?: string): Promise<MediaView[]> {
  await requireUser("view");
  return (await listMedia({ query: String(query ?? "").slice(0, 100), kind: kind ? String(kind) : undefined })).map(toView(await baseUrl()));
}

export async function setAltAction(id: string, alt: string): Promise<void> {
  await requireUser("edit");
  if (!z.uuid().safeParse(id).success) return;
  await setAlt(id, String(alt ?? ""));
  revalidatePath("/media");
}

export async function deleteMediaAction(id: string): Promise<{ ok: true } | { error: string }> {
  await requireUser("edit");
  const t = await getT();
  if (!z.uuid().safeParse(id).success) return { error: t("That file does not exist.") };
  const r = await deleteMedia(id);
  revalidatePath("/media");
  return r.ok ? { ok: true } : { error: t(r.error) };
}
