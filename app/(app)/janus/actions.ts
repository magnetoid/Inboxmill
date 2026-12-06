"use server";

import { revalidatePath } from "next/cache";
import { requireOwner } from "@/lib/session";
import { newConversation } from "@/lib/janus/chat";
import { removeJanus, saveJanusSettings } from "@/lib/janus/settings";

type Result = { ok: true } | { error: string };

export async function newChatAction(): Promise<Result> {
  await requireOwner();
  await newConversation();
  revalidatePath("/janus");
  return { ok: true };
}

export async function saveJanusAction(input: { url: string; apiKey: string }): Promise<Result> {
  await requireOwner();
  const r = await saveJanusSettings({ url: String(input?.url ?? ""), apiKey: String(input?.apiKey ?? "") });
  revalidatePath("/settings");
  revalidatePath("/janus");
  return r.ok ? { ok: true } : { error: r.error };
}

export async function removeJanusAction(): Promise<Result> {
  await requireOwner();
  await removeJanus();
  revalidatePath("/settings");
  revalidatePath("/janus");
  return { ok: true };
}
