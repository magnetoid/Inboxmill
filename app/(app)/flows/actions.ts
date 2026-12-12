"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/session";
import { createFlow, deleteFlow, flowPeople, getFlow, restartTest, setFlowStatus, takeOut, TOO_DEEP, updateFlow, type Step, type StepInput, type Trigger, type Waiting } from "@/lib/flows/service";
import { makeReadyFlow, READY_FLOWS } from "@/lib/flows/library";
import { MAX_DEPTH, type Rules } from "@/lib/flows/types";
import { getT } from "@/lib/i18n/server";
import type { T } from "@/lib/i18n/translate";

const msg = (t: T, e: unknown) =>
  e instanceof z.ZodError
    ? t("Check what you entered: something is missing or too long.")
    : e instanceof Error
      ? e.message === TOO_DEEP
        ? t("Branches can go at most {n} deep.", { n: MAX_DEPTH })
        : t(e.message)
      : t("Something went wrong.");

export async function newFlowAction(input: { name: string; trigger: Trigger }): Promise<{ id: string } | { error: string }> {
  await requireUser("edit");
  const t = await getT();
  if (!String(input?.name ?? "").trim()) return { error: t("Give the flow a name.") };
  try {
    const f = await createFlow({ name: input.name, trigger: input.trigger });
    revalidatePath("/flows");
    return { id: f.id };
  } catch (e) {
    return { error: msg(t, e) };
  }
}

/** A ready-made flow as a draft, with its name in the language of who picks it. */
export async function readyFlowAction(id: string): Promise<{ id: string } | { error: string }> {
  await requireUser("edit");
  const t = await getT();
  try {
    const ready = READY_FLOWS.find((r) => r.id === id);
    const f = await makeReadyFlow(String(id), ready && t(ready.name));
    revalidatePath("/flows");
    return { id: f.id };
  } catch (e) {
    return { error: msg(t, e) };
  }
}

export async function saveFlowAction(id: string, patch: { name?: string; trigger?: Trigger; steps?: StepInput[]; holdoutPercent?: number; transactional?: boolean; rules?: Rules }): Promise<{ steps: Step[]; trigger: Trigger; name: string } | { error: string }> {
  await requireUser("edit");
  const t = await getT();
  try {
    const f = await updateFlow(id, patch);
    revalidatePath("/flows");
    revalidatePath(`/flows/${id}`);
    return { steps: f.steps, trigger: f.trigger, name: f.name };
  } catch (e) {
    return { error: msg(t, e) };
  }
}

export async function flowStatusAction(id: string, status: "live" | "paused"): Promise<{ ok: true } | { error: string }> {
  await requireUser("send");
  const t = await getT();
  const r = await setFlowStatus(id, status);
  revalidatePath("/flows");
  revalidatePath(`/flows/${id}`);
  return r.ok ? { ok: true } : { error: t(r.error) };
}

/** Who waits at a step now. */
export async function flowPeopleAction(id: string, stepId: string): Promise<Waiting[]> {
  await requireUser("view");
  return flowPeople(String(id), String(stepId));
}

export async function takeOutAction(id: string, runId: string): Promise<{ ok: true }> {
  await requireUser("send");
  await takeOut(String(id), String(runId));
  revalidatePath(`/flows/${id}`);
  return { ok: true };
}

/** A test of two ways starts over, also while the flow is live. */
export async function restartTestAction(id: string, stepId: string): Promise<{ ok: true }> {
  await requireUser("send");
  await restartTest(String(id), String(stepId));
  revalidatePath(`/flows/${id}`);
  return { ok: true };
}

export async function deleteFlowAction(id: string): Promise<{ ok: true }> {
  // Deleting a live flow stops it, which only those who may send can do.
  await requireUser((await getFlow(String(id)).catch(() => null))?.status === "live" ? "send" : "edit");
  await deleteFlow(id);
  revalidatePath("/flows");
  return { ok: true };
}
