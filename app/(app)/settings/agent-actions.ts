"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { m } from "@/lib/i18n/translate";
import { requireUser } from "@/lib/session";
import { createKey, revokeKey } from "@/lib/mcp/keys";
import { listActions } from "@/lib/mcp/activity";

const input = z.object({ name: z.string().trim().min(1, m("Give the key a name.")).max(100), access: z.enum(["read", "prepare"]) });

export async function createKeyAction(raw: { name: string; access: string }): Promise<{ secret: string } | { error: string }> {
  await requireUser("manage");
  const parsed = input.safeParse(raw);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? m("Check the fields.") };
  const { secret } = await createKey(parsed.data);
  revalidatePath("/settings");
  return { secret };
}

export async function revokeKeyAction(id: string): Promise<void> {
  await requireUser("manage");
  if (!z.uuid().safeParse(id).success) return;
  await revokeKey(id);
  revalidatePath("/settings");
  revalidatePath("/campaigns");
}

export type ActionRow = { id: string; keyName: string; tool: string; summary: string; ok: boolean; error: string | null; at: string };

export async function listActionsAction(keyId?: string): Promise<ActionRow[]> {
  await requireUser("manage");
  const rows = await listActions({ keyId: keyId && z.uuid().safeParse(keyId).success ? keyId : undefined });
  return rows.map((r) => ({ id: r.id, keyName: r.keyName, tool: r.tool, summary: r.summary, ok: r.ok, error: r.error, at: r.createdAt.toISOString() }));
}
