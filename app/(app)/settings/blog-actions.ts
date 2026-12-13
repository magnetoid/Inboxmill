"use server";

import { revalidatePath } from "next/cache";
import { showMessage } from "@/lib/campaigns/messages";
import { savePostDrafts } from "@/lib/email/new-posts";
import { getT } from "@/lib/i18n/server";
import { requireUser } from "@/lib/session";

export async function savePostDraftsAction(input: { on: boolean; feed: string; templateId: string | null }): Promise<{ ok: true } | { error: string }> {
  await requireUser("manage");
  const t = await getT();
  const feed = String(input?.feed ?? "").trim();
  const templateId = /^[0-9a-f-]{36}$/i.test(String(input?.templateId)) ? input.templateId : null;
  const r = await savePostDrafts({ on: !!input?.on, feed: !feed || /^https?:\/\//i.test(feed) ? feed : `https://${feed}`, templateId });
  revalidatePath("/settings");
  return r.ok ? r : { error: showMessage(t, r.error) };
}
