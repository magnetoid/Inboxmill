"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { approveAudience, createAudience, declineAudience, deleteAudience, getAudience, queueSync, setPaused, takeSavedFilter } from "@/lib/ads/service";
import { requireUser } from "@/lib/session";
import { m } from "@/lib/i18n/translate";

type Result = { ok: true } | { error: string };
const done = (r: { ok: true } | { ok: false; error: string }): Result => {
  revalidatePath("/ads");
  return r.ok ? { ok: true } : { error: r.error };
};
const isId = (id: unknown): id is string => z.uuid().safeParse(id).success;
const BAD: Result = { error: m("That audience is gone.") };
const me = async () => ({ kind: "user" as const, id: (await requireUser("send")).id });

export async function createAudienceAction(input: { platform: string; name: string; savedFilterId: string; seenFilter: string; confirmed: boolean }): Promise<Result> {
  const actor = await me();
  const r = await createAudience({ platform: input?.platform as "meta", name: String(input?.name ?? ""), savedFilterId: String(input?.savedFilterId ?? ""), seenFilter: String(input?.seenFilter ?? ""), confirmed: input?.confirmed === true }, actor);
  return done(r.ok ? { ok: true } : r);
}
export async function approveAudienceAction(id: string, seenHash: string, confirmed: boolean): Promise<Result> {
  const actor = await me();
  return isId(id) ? done(await approveAudience(id, String(seenHash), actor, confirmed === true)) : BAD;
}
export async function declineAudienceAction(id: string): Promise<Result> {
  const actor = await me();
  return isId(id) ? done(await declineAudience(id, "", actor)) : BAD;
}
export async function pauseAudienceAction(id: string, paused: boolean): Promise<Result> {
  const actor = await me();
  return isId(id) ? done(await setPaused(id, !!paused, actor)) : BAD;
}
export async function takeFilterAction(id: string, seenFilter: string): Promise<Result> {
  const actor = await me();
  return isId(id) ? done(await takeSavedFilter(id, String(seenFilter ?? ""), actor)) : BAD;
}
export async function deleteAudienceAction(id: string): Promise<Result> {
  const actor = await me();
  return isId(id) ? done(await deleteAudience(id, actor)) : BAD;
}
/** Syncs it in the background, now rather than tonight. */
export async function syncNowAction(id: string): Promise<Result> {
  await requireUser("send");
  if (!isId(id)) return BAD;
  const a = await getAudience(id);
  if (a?.status !== "active") return { error: m("Only an audience that syncs can be synced now.") };
  return done((await queueSync(id)) ? { ok: true } : { ok: false, error: m("The sync could not be started. It runs tonight anyway.") });
}
