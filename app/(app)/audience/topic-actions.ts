"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/session";
import { addTopic, deleteTopic, updateTopic } from "@/lib/contacts/topics";
import { getT } from "@/lib/i18n/server";

type R = { ok: true } | { ok: false; error: string };

export async function saveTopicAction(id: string | null, input: { name: string; description: string }): Promise<R> {
  await requireUser("edit");
  const r = id ? await updateTopic(id, input) : await addTopic(input);
  if (r.ok) revalidatePath("/audience");
  return r.ok ? { ok: true } : { ok: false, error: (await getT())(r.error) };
}

export async function deleteTopicAction(id: string): Promise<R> {
  await requireUser("edit");
  await deleteTopic(id);
  revalidatePath("/audience");
  return { ok: true };
}
