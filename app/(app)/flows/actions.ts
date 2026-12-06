"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireOwner } from "@/lib/session";
import { createFlow, deleteFlow, setFlowStatus, updateFlow, type Step, type StepInput, type Trigger } from "@/lib/flows/service";

const msg = (e: unknown) => (e instanceof z.ZodError ? "Check what you entered: something is missing or too long." : e instanceof Error ? e.message : "Something went wrong.");

export async function newFlowAction(input: { name: string; trigger: Trigger }): Promise<{ id: string } | { error: string }> {
  await requireOwner();
  if (!String(input?.name ?? "").trim()) return { error: "Give the flow a name." };
  try {
    const f = await createFlow({ name: input.name, trigger: input.trigger });
    revalidatePath("/flows");
    return { id: f.id };
  } catch (e) {
    return { error: msg(e) };
  }
}

export async function saveFlowAction(id: string, patch: { name?: string; trigger?: Trigger; steps?: StepInput[] }): Promise<{ steps: Step[]; trigger: Trigger; name: string } | { error: string }> {
  await requireOwner();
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
  await requireOwner();
  const r = await setFlowStatus(id, status);
  revalidatePath("/flows");
  revalidatePath(`/flows/${id}`);
  return r.ok ? { ok: true } : { error: r.error };
}

export async function deleteFlowAction(id: string): Promise<{ ok: true }> {
  await requireOwner();
  await deleteFlow(id);
  revalidatePath("/flows");
  return { ok: true };
}
