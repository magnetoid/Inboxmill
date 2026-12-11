"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { m } from "@/lib/i18n/translate";
import { requireUser } from "@/lib/session";
import { approveRequest, declineRequest } from "@/lib/mcp/connection-requests";

export async function approveRequestAction(id: string): Promise<{ ok: true } | { error: string }> {
  const owner = await requireUser("manage");
  if (!z.uuid().safeParse(id).success) return { error: m("This request is no longer waiting.") };
  const r = await approveRequest(id, { kind: "user", id: owner.id });
  revalidatePath("/settings");
  revalidatePath("/");
  return r.ok ? { ok: true } : { error: r.error };
}

export async function declineRequestAction(id: string, reason: string): Promise<void> {
  await requireUser("manage");
  if (!z.uuid().safeParse(id).success) return;
  await declineRequest(id, String(reason ?? ""));
  revalidatePath("/settings");
  revalidatePath("/");
}
