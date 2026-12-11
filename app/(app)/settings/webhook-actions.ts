"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/session";
import { addEndpoint, deleteEndpoint, listDeliveries, redeliver, revealSecret, rotateSecret, sendPing, updateEndpoint } from "@/lib/events/endpoints";

type R<T = object> = ({ ok: true } & T) | { ok: false; error: string };
const uuid = z.uuid();
const GONE = { ok: false as const, error: "That address is gone." };

export async function addWebhookAction(url: string, events: string[]): Promise<R<{ secret: string }>> {
  await requireUser("manage");
  if (typeof url !== "string" || !Array.isArray(events)) return { ok: false, error: "Check the fields." };
  const r = await addEndpoint(url, events.map(String));
  revalidatePath("/settings");
  return r.ok ? { ok: true, secret: r.secret } : r;
}

export async function updateWebhookAction(id: string, patch: { url?: string; events?: string[]; status?: "active" | "paused" }): Promise<R> {
  await requireUser("manage");
  if (!uuid.safeParse(id).success) return GONE;
  const clean = z.object({ url: z.string().max(2000).optional(), events: z.array(z.string()).max(20).optional(), status: z.enum(["active", "paused"]).optional() }).safeParse(patch);
  if (!clean.success) return { ok: false, error: "Check the fields." };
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
  if (!uuid.safeParse(deliveryId).success) return { ok: false, error: "That delivery is gone." };
  return redeliver(deliveryId);
}
