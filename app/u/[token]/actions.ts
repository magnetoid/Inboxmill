"use server";

import { redirect } from "next/navigation";
import { verifyToken } from "@/lib/crypto";
import { recordUnsubscribe } from "@/lib/campaigns/events";

export async function unsubscribeAction(form: FormData) {
  const token = String(form.get("token") ?? "");
  const t = verifyToken(token);
  if (t?.k === "u") await recordUnsubscribe(t.s);
  redirect(`/u/${token}?done=1`);
}
