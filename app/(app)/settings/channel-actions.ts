"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/session";
import { removeTextSettings, saveTextSettings, sendTestText, setQuietZone } from "@/lib/channels/settings";

type Result = { ok: true } | { error: string };
const out = (r: { ok: true } | { ok: false; error: string }): Result => (r.ok ? { ok: true } : { error: r.error });

export async function saveTextAction(input: { accountSid: string; authToken: string; smsFrom: string; whatsappFrom: string }): Promise<Result> {
  await requireUser("manage");
  const r = await saveTextSettings({ accountSid: String(input?.accountSid ?? ""), authToken: String(input?.authToken ?? ""), smsFrom: String(input?.smsFrom ?? ""), whatsappFrom: String(input?.whatsappFrom ?? "") });
  revalidatePath("/settings");
  return out(r);
}

export async function removeTextAction(): Promise<Result> {
  await requireUser("manage");
  await removeTextSettings();
  revalidatePath("/settings");
  return { ok: true };
}

export async function testTextAction(input: { channel: string; to: string }): Promise<Result> {
  await requireUser("manage");
  return out(await sendTestText(input?.channel === "whatsapp" ? "whatsapp" : "sms", String(input?.to ?? "")));
}

export async function quietZoneAction(timeZone: string): Promise<Result> {
  await requireUser("manage");
  const r = await setQuietZone(String(timeZone ?? ""));
  revalidatePath("/settings");
  return out(r);
}
