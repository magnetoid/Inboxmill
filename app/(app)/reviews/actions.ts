"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getT } from "@/lib/i18n/server";
import { answer, approveReviewReply, decide, declineReviewReply, deleteReview } from "@/lib/reviews/service";
import { saveReviewSettings } from "@/lib/reviews/settings";
import type { ReviewSettings } from "@/lib/reviews/types";
import { requireUser } from "@/lib/session";

type Result = { ok: true } | { error: string };
async function by(user: { id: string }, id: unknown, fn: (id: string, actor: { kind: "user"; id: string }) => Promise<{ ok: true } | { ok: false; error: string }>): Promise<Result> {
  const t = await getT();
  if (!z.uuid().safeParse(id).success) return { error: t("Reload the page and try again.") };
  const r = await fn(id as string, { kind: "user", id: user.id });
  revalidatePath("/reviews");
  return r.ok ? { ok: true } : { error: t(r.error) };
}

/** `seen`: when the review on the owner's screen was written. */
export async function decideAction(id: string, status: "published" | "rejected", seen: string): Promise<Result> {
  const user = await requireUser("send");
  return by(user, id, (i, who) => decide(i, status === "published" ? "published" : "rejected", who, new Date(String(seen))));
}
export async function answerAction(id: string, text: string): Promise<Result> {
  const user = await requireUser("send");
  return by(user, id, (i, who) => answer(i, String(text), who));
}
export async function deleteReviewAction(id: string): Promise<Result> {
  const user = await requireUser("send");
  return by(user, id, async (i, who) => {
    await deleteReview(i, who);
    return { ok: true };
  });
}
export async function approveAnswerAction(id: string, seenHash: string): Promise<Result> {
  const user = await requireUser("send");
  return by(user, id, (i, who) => approveReviewReply(i, String(seenHash), who));
}
export async function declineAnswerAction(id: string): Promise<Result> {
  const user = await requireUser("send");
  return by(user, id, (i, who) => declineReviewReply(i, "", who));
}

export async function saveReviewSettingsAction(input: ReviewSettings): Promise<Result> {
  await requireUser("manage");
  const t = await getT();
  const r = await saveReviewSettings(input);
  revalidatePath("/reviews");
  return r.ok ? { ok: true } : { error: t(r.error) };
}
