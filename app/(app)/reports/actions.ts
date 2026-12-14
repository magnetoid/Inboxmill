"use server";

import { revalidatePath } from "next/cache";
import { saveBoard } from "@/lib/reports/board";
import { saveWeekly, sendWeeklyTo } from "@/lib/reports/weekly";
import { requireUser } from "@/lib/session";

/** Everyone arranges their own page, viewers too. */
export async function saveBoardAction(cards: string[]): Promise<{ ok: true } | { error: string }> {
  const me = await requireUser("view");
  const r = await saveBoard(me.id, cards);
  revalidatePath("/reports");
  return r.ok ? { ok: true } : { error: r.error };
}

export async function saveWeeklyAction(members: string[]): Promise<{ ok: true } | { error: string }> {
  await requireUser("manage");
  const r = await saveWeekly(members);
  revalidatePath("/reports");
  return r.ok ? { ok: true } : { error: r.error };
}

/** Last week's email, to the person who clicks and nobody else. */
export async function sendWeeklyNowAction(): Promise<{ ok: true; to: string } | { error: string }> {
  const me = await requireUser("manage");
  const r = await sendWeeklyTo(me.id);
  return r.ok ? { ok: true, to: r.to } : { error: r.error };
}
