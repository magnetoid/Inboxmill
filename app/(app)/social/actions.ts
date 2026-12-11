"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { chooseProfile, finishConnect, setHidden, startConnect, syncAccounts } from "@/lib/social/accounts";
import { confirmBoost, dropBoost, prepareBoost, stopBoost, type boostInput } from "@/lib/social/boosts";
import { approveReply, declineReply, pollInbox, reply, setDone } from "@/lib/social/inbox";
import { approvePost, createPost, declinePost, deletePost, postInput, retryTarget, schedulePost, unschedulePost, updatePost, type PostInput, type R } from "@/lib/social/posts";
import { getT } from "@/lib/i18n/server";
import { requireUser } from "@/lib/session";

type Result = { ok: true } | { error: string };
/** Errors from lib/social come marked, or already in the reader's language. Zernio's own words pass through as they are. */
const said = async (error: string) => (await getT())(error);
const done = async (r: R): Promise<Result> => {
  revalidatePath("/social", "layout");
  return r.ok ? { ok: true } : { error: await said(r.error) };
};
const isId = (v: unknown): v is string => z.uuid().safeParse(v).success;
const bad = async (): Promise<Result> => {
  const t = await getT();
  return { error: t("Reload the page and try again.") };
};

export async function refreshChannelsAction(): Promise<Result> {
  await requireUser("manage");
  return done(await syncAccounts());
}

export async function connectChannelAction(platform: string, values: Record<string, string>): Promise<{ ok: true; url?: string; choose?: boolean } | { error: string }> {
  await requireUser("manage");
  const input = z.object({ platform: z.string().max(40), values: z.record(z.string().max(40), z.string().max(300)) }).safeParse({ platform, values });
  const t = await getT();
  if (!input.success) return { error: t("Check the values and try again.") };
  const r = await startConnect(input.data.platform, input.data.values);
  revalidatePath("/social", "layout");
  return r.ok ? { ok: true, url: r.url, choose: !!r.choose } : { error: t(r.error) };
}

export async function choosePagesAction(optionIds: string[]): Promise<Result> {
  await requireUser("manage");
  const input = z.array(z.string().max(300)).max(25).safeParse(optionIds);
  return input.success ? done(await finishConnect(input.data)) : bad();
}

export async function chooseProfileAction(id: string): Promise<Result> {
  await requireUser("manage");
  return done(await chooseProfile(String(id)));
}

export async function hideChannelAction(id: string, hidden: boolean): Promise<Result> {
  await requireUser("manage");
  if (!isId(id)) return bad();
  await setHidden(id, !!hidden);
  return done({ ok: true });
}

/** Saves the composer. With `go`, also sends it on its way: at its time, or now when it has none. */
export async function savePostAction(id: string | null, raw: PostInput, go: boolean): Promise<{ id: string; error?: string } | { error: string }> {
  await requireUser(go ? "send" : "edit");
  const input = postInput.safeParse(raw);
  const t = await getT();
  if (!input.success || (id !== null && !isId(id))) return { error: t("Check the post and try again.") };
  try {
    const saved = new Date();
    const p = id ? await updatePost(id, input.data, saved) : await createPost(input.data);
    const r: R = go ? await schedulePost(p.id, input.data.scheduledAt ?? null, id ? saved : p.updatedAt) : { ok: true };
    revalidatePath("/social", "layout");
    // Saved, even when it cannot go out yet.
    return r.ok ? { id: p.id } : { id: p.id, error: t(r.error) };
  } catch (e) {
    return { error: e instanceof Error && /^(Only a draft|A channel)/.test(e.message) ? t(e.message) : t("Something went wrong. Try again.") };
  }
}

export async function deletePostAction(id: string): Promise<Result> {
  await requireUser("edit");
  return isId(id) ? done(await deletePost(id)) : bad();
}
export async function unscheduleAction(id: string): Promise<Result> {
  await requireUser("send");
  return isId(id) ? done(await unschedulePost(id)) : bad();
}
export async function retryAction(targetId: string): Promise<Result> {
  await requireUser("send");
  return isId(targetId) ? done(await retryTarget(targetId)) : bad();
}
export async function approvePostAction(id: string, seenHash: string): Promise<Result> {
  const owner = await requireUser("send");
  return isId(id) ? done(await approvePost(id, String(seenHash), { kind: "user", id: owner.id })) : bad();
}
export async function declinePostAction(id: string, reason: string): Promise<Result> {
  const owner = await requireUser("send");
  return isId(id) ? done(await declinePost(id, String(reason ?? ""), { kind: "user", id: owner.id })) : bad();
}

export async function replyAction(itemId: string, text: string): Promise<Result> {
  await requireUser("send");
  return isId(itemId) && typeof text === "string" ? done(await reply(itemId, text)) : bad();
}
export async function doneAction(itemId: string, isDone: boolean): Promise<Result> {
  await requireUser("edit");
  if (!isId(itemId)) return bad();
  await setDone(itemId, !!isDone);
  return done({ ok: true });
}
export async function approveReplyAction(id: string, seenHash: string): Promise<Result> {
  const owner = await requireUser("send");
  return isId(id) ? done(await approveReply(id, String(seenHash), { kind: "user", id: owner.id })) : bad();
}
export async function declineReplyAction(id: string, reason: string): Promise<Result> {
  const owner = await requireUser("send");
  return isId(id) ? done(await declineReply(id, String(reason ?? ""), { kind: "user", id: owner.id })) : bad();
}

/** Has Meta check a boost. Spends nothing. */
export async function prepareBoostAction(raw: z.input<typeof boostInput>): Promise<{ ok: true; id: string } | { error: string }> {
  await requireUser("edit");
  const r = await prepareBoost(raw);
  revalidatePath("/social", "layout");
  return r.ok ? r : { error: await said(r.error) };
}
export async function confirmBoostAction(id: string, seenHash: string): Promise<Result> {
  const owner = await requireUser("send");
  return isId(id) ? done(await confirmBoost(id, String(seenHash), { kind: "user", id: owner.id })) : bad();
}
export async function dropBoostAction(id: string, reason: string): Promise<Result> {
  const owner = await requireUser("send");
  return isId(id) ? done(await dropBoost(id, String(reason ?? ""), { kind: "user", id: owner.id })) : bad();
}
export async function stopBoostAction(id: string): Promise<Result> {
  const owner = await requireUser("send");
  return isId(id) ? done(await stopBoost(id, { kind: "user", id: owner.id })) : bad();
}
export async function checkInboxAction(): Promise<Result> {
  await requireUser("edit");
  await pollInbox();
  return done({ ok: true });
}
