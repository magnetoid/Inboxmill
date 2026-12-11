"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/session";
import { addSite, listSites, removeSite } from "@/lib/site/sites";
import { createForm, deleteForm, FORM_KINDS, getForm, setFormStatus, updateForm, type FormKind, type FormPatch } from "@/lib/site/forms";

/** A live form is on the shop for everyone: changing or removing it is as much as putting it live. */
const needFor = async (id: string) => requireUser(isId(id) && (await getForm(id))?.status === "live" ? "send" : "edit");

const msg = (e: unknown) => (e instanceof z.ZodError ? (e.issues[0]?.message ?? "Check the form.") : e instanceof Error ? e.message : "Something went wrong.");
const isId = (id: unknown): id is string => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id);

export async function createFormAction(name: string, kind: string): Promise<{ id: string } | { error: string }> {
  await requireUser("edit");
  if (typeof name !== "string" || !name.trim()) return { error: "Give the form a name." };
  if (!(FORM_KINDS as readonly string[]).includes(kind)) return { error: "Choose what kind of form this is." };
  const f = await createForm({ name, kind: kind as FormKind });
  revalidatePath("/forms");
  return { id: f.id };
}

export async function saveFormAction(id: string, patch: FormPatch): Promise<{ ok: true } | { error: string }> {
  await needFor(id);
  if (!isId(id)) return { error: "This form no longer exists." };
  try {
    await updateForm(id, { name: patch.name, content: patch.content, contentB: patch.contentB, trigger: patch.trigger, tags: patch.tags, confirm: patch.confirm });
    revalidatePath("/forms");
    return { ok: true };
  } catch (e) {
    return { error: msg(e) };
  }
}

export async function setFormStatusAction(id: string, status: "live" | "paused"): Promise<{ ok: true } | { error: string }> {
  await requireUser("send");
  if (!isId(id) || (status !== "live" && status !== "paused")) return { error: "This form no longer exists." };
  const r = await setFormStatus(id, status);
  revalidatePath("/forms");
  revalidatePath(`/forms/${id}`);
  return r.ok ? { ok: true } : { error: r.error };
}

export async function deleteFormAction(id: string): Promise<{ ok: true } | { error: string }> {
  await needFor(id);
  if (!isId(id)) return { error: "This form no longer exists." };
  await deleteForm(id);
  revalidatePath("/forms");
  return { ok: true };
}

export async function addSiteAction(address: string): Promise<{ ok: true } | { error: string }> {
  await requireUser("manage");
  const r = await addSite(typeof address === "string" ? address : "");
  revalidatePath("/forms");
  revalidatePath("/settings");
  return r.ok ? { ok: true } : { error: r.error };
}

export async function removeSiteAction(host: string): Promise<{ ok: true } | { error: string }> {
  await requireUser("manage");
  if (typeof host !== "string" || !(await listSites()).includes(host)) return { error: "That site is not on the list." };
  await removeSite(host);
  revalidatePath("/forms");
  revalidatePath("/settings");
  return { ok: true };
}
