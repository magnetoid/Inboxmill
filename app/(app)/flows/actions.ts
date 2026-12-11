"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/session";
import { createFlow, deleteFlow, getFlow, setFlowStatus, updateFlow, type Step, type StepInput, type Trigger } from "@/lib/flows/service";

const msg = (e: unknown) => (e instanceof z.ZodError ? "Check what you entered: something is missing or too long." : e instanceof Error ? e.message : "Something went wrong.");

export async function newFlowAction(input: { name: string; trigger: Trigger }): Promise<{ id: string } | { error: string }> {
  await requireUser("edit");
  if (!String(input?.name ?? "").trim()) return { error: "Give the flow a name." };
  try {
    const f = await createFlow({ name: input.name, trigger: input.trigger });
    revalidatePath("/flows");
    return { id: f.id };
  } catch (e) {
    return { error: msg(e) };
  }
}

export async function saveFlowAction(id: string, patch: { name?: string; trigger?: Trigger; steps?: StepInput[]; holdoutPercent?: number }): Promise<{ steps: Step[]; trigger: Trigger; name: string } | { error: string }> {
  await requireUser("edit");
  try {
    const f = await updateFlow(id, patch);
    revalidatePath("/flows");
    revalidatePath(`/flows/${id}`);
    return { steps: f.steps, trigger: f.trigger, name: f.name };
  } catch (e) {
    return { error: msg(e) };
  }
}

export async function flowStatusAction(id: string, status: "live" | "paused"): Promise<{ ok: true } | { error: string }> {
  await requireUser("send");
  const r = await setFlowStatus(id, status);
  revalidatePath("/flows");
  revalidatePath(`/flows/${id}`);
  return r.ok ? { ok: true } : { error: r.error };
}

export async function deleteFlowAction(id: string): Promise<{ ok: true }> {
  // Deleting a live flow stops it, which only those who may send can do.
  await requireUser((await getFlow(String(id)).catch(() => null))?.status === "live" ? "send" : "edit");
  await deleteFlow(id);
  revalidatePath("/flows");
  return { ok: true };
}
