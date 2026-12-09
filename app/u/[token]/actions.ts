"use server";

import { redirect } from "next/navigation";
import { verifyToken } from "@/lib/crypto";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { contacts, sends } from "@/db/schema";
import { recordUnsubscribe } from "@/lib/campaigns/events";
import { savePreferences } from "@/lib/contacts/topics";

export async function unsubscribeAction(form: FormData) {
  const token = String(form.get("token") ?? "");
  const t = verifyToken(token);
  if (t?.k === "u") await recordUnsubscribe(t.s);
  redirect(`/u/${token}?done=1`);
}

/** Keeps the ticked topics and drops the rest. The person stays subscribed. */
export async function preferencesAction(form: FormData) {
  const token = String(form.get("token") ?? "");
  const t = verifyToken(token);
  if (t?.k !== "u" || !/^[0-9a-f-]{36}$/i.test(t.s)) redirect(`/u/${token}`);
  const [send] = await db.select({ contactId: sends.contactId }).from(sends).where(eq(sends.id, t.s));
  if (!send?.contactId) redirect(`/u/${token}`);
  const [c] = await db.select({ status: contacts.status }).from(contacts).where(eq(contacts.id, send.contactId));
  // Someone already unsubscribed is not signed back up by ticking a box.
  if (c?.status === "subscribed") await savePreferences(send.contactId, form.getAll("topic").map(String));
  redirect(`/u/${token}?saved=1`);
}
