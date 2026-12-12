"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/session";
import { saveSendingRules } from "@/lib/campaigns/timing";
import { saveTracking } from "@/lib/tracking";
import { countWouldBeQuiet, saveSunset, SUNSET_MONTHS } from "@/lib/contacts/quiet";

export async function saveSendingAction(input: { limitHours: number | null; warmup: boolean }): Promise<{ ok: true } | { error: string }> {
  await requireUser("manage");
  const r = await saveSendingRules({ limitHours: input?.limitHours == null ? null : Number(input.limitHours), warmup: !!input?.warmup });
  revalidatePath("/settings");
  return r.ok ? { ok: true } : { error: r.error };
}

export async function saveTrackingAction(input: unknown): Promise<{ ok: true } | { error: string }> {
  await requireUser("manage");
  const r = await saveTracking(input);
  revalidatePath("/settings");
  return r.ok ? { ok: true } : { error: r.error };
}

/** How many people the rule would leave out today, shown before the owner turns it on. */
export async function countQuietAction(months: number): Promise<number> {
  await requireUser("manage");
  if (!(SUNSET_MONTHS as readonly number[]).includes(months)) return 0;
  return countWouldBeQuiet(months);
}

export async function saveSunsetAction(months: number | null): Promise<{ ok: true } | { error: string }> {
  await requireUser("manage");
  const r = await saveSunset({ months });
  revalidatePath("/settings");
  return r.ok ? { ok: true } : { error: r.error };
}
