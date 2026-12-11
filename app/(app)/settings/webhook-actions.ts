"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { m } from "@/lib/i18n/translate";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n/server";
import { addEndpoint, MAX_ENDPOINTS, deleteEndpoint, listDeliveries, redeliver, revealSecret, rotateSecret, sendPing, updateEndpoint } from "@/lib/events/endpoints";

type R<T = object> = ({ ok: true } & T) | { ok: false; error: string };
const uuid = z.uuid();
const GONE = { ok: false as const, error: m("That address is gone.") };

export async function addWebhookAction(url: string, events: string[]): Promise<R<{ secret: string }>> {
  await requireUser("manage");
  if (typeof url !== "string" || !Array.isArray(events)) return { ok: false, error: m("Check the fields.") };
  const r = await addEndpoint(url, events.map(String));
  revalidatePath("/settings");
  if (r.ok) return { ok: true, secret: r.secret };
  // The one refusal that carries a number.
  if (r.error === `You can have at most ${MAX_ENDPOINTS} webhook addresses.`) {
    const t = await getT();
    return { ok: false, error: t("You can have at most {n, number} webhook addresses.", { n: MAX_ENDPOINTS }) };
  }
  return r;
}

export async function updateWebhookAction(id: string, patch: { url?: string; events?: string[]; status?: "active" | "paused" }): Promise<R> {
  await requireUser("manage");
  if (!uuid.safeParse(id).success) return GONE;
  const clean = z.object({ url: z.string().max(2000).optional(), events: z.array(z.string()).max(20).optional(), status: z.enum(["active", "paused"]).optional() }).safeParse(patch);
  if (!clean.success) return { ok: false, error: m("Check the fields.") };
  const r = await updateEndpoint(id, clean.data);
  revalidatePath("/settings");
  return r;
}

export async function deleteWebhookAction(id: string): Promise<void> {
  await requireUser("manage");
  if (!uuid.safeParse(id).success) return;
  await deleteEndpoint(id);
  revalidatePath("/settings");
}

export async function webhookSecretAction(id: string, fresh: boolean): Promise<R<{ secret: string }>> {
  await requireUser("manage");
  if (!uuid.safeParse(id).success) return GONE;
  const secret = fresh ? await rotateSecret(id) : await revealSecret(id);
  return secret ? { ok: true, secret } : GONE;
}

export async function pingWebhookAction(id: string): Promise<R> {
  await requireUser("manage");
  if (!uuid.safeParse(id).success) return GONE;
  return sendPing(id);
}

export type DeliveryRow = { id: string; event: string; status: string; attempts: number; responseStatus: number | null; error: string | null; at: string; next: string | null };

export async function webhookDeliveriesAction(id: string): Promise<DeliveryRow[]> {
  await requireUser("manage");
  if (!uuid.safeParse(id).success) return [];
  return (await listDeliveries(id)).map((d) => ({
    id: d.id,
    event: d.event,
    status: d.status,
    attempts: d.attempts,
    responseStatus: d.responseStatus,
    error: d.error,
    at: d.createdAt.toISOString(),
    next: d.status === "waiting" ? d.nextAttemptAt.toISOString() : null,
  }));
}

export async function redeliverAction(deliveryId: string): Promise<R> {
  await requireUser("manage");
  if (!uuid.safeParse(deliveryId).success) return { ok: false, error: m("That delivery is gone.") };
  return redeliver(deliveryId);
}
