"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/session";
import { saveSendingRules } from "@/lib/campaigns/timing";

export async function saveSendingAction(input: { limitHours: number | null; warmup: boolean }): Promise<{ ok: true } | { error: string }> {
  await requireUser("manage");
  const r = await saveSendingRules({ limitHours: input?.limitHours == null ? null : Number(input.limitHours), warmup: !!input?.warmup });
  revalidatePath("/settings");
  return r.ok ? { ok: true } : { error: r.error };
}
