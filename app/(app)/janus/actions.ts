"use server";

import { revalidatePath } from "next/cache";
import { getT } from "@/lib/i18n/server";
import { requireUser } from "@/lib/session";
import { newConversation } from "@/lib/janus/chat";
import { removeJanus, saveJanusSettings } from "@/lib/janus/settings";

type Result = { ok: true } | { error: string };

export async function newChatAction(): Promise<Result> {
  await requireUser("manage");
  await newConversation();
  revalidatePath("/janus");
  return { ok: true };
}

export async function saveJanusAction(input: { url: string; apiKey: string }): Promise<Result> {
  await requireUser("manage");
  const r = await saveJanusSettings({ url: String(input?.url ?? ""), apiKey: String(input?.apiKey ?? "") });
  revalidatePath("/settings");
  revalidatePath("/janus");
  return r.ok ? { ok: true } : { error: (await getT())(r.error) };
}

export async function removeJanusAction(): Promise<Result> {
  await requireUser("manage");
  await removeJanus();
  revalidatePath("/settings");
  revalidatePath("/janus");
  return { ok: true };
}
