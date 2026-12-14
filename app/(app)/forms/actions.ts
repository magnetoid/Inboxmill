"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUser } from "@/lib/session";
import { addSite, listSites, removeSite } from "@/lib/site/sites";
import { createForm, deleteForm, FORM_KINDS, getForm, setFormStatus, updateForm, type FormKind, type FormPatch } from "@/lib/site/forms";
import { findDesign } from "@/lib/site/form-designs";
import { searchProducts } from "@/lib/shop/products";
import { getT } from "@/lib/i18n/server";
import type { T } from "@/lib/i18n/translate";

/** A live form is on the shop for everyone: changing or removing it is as much as putting it live. */
const needFor = async (id: string) => requireUser(isId(id) && (await getForm(id))?.status === "live" ? "send" : "edit");

const msg = (t: T, e: unknown) => (e instanceof z.ZodError ? t(e.issues[0]?.message ?? "Check the form.") : e instanceof Error ? t(e.message) : t("Something went wrong."));
const isId = (id: unknown): id is string => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id);

export async function createFormAction(name: string, kind: string, design = ""): Promise<{ id: string } | { error: string }> {
  await requireUser("edit");
  const t = await getT();
  if (typeof name !== "string" || !name.trim()) return { error: t("Give the form a name.") };
  if (design ? !findDesign(String(design)) : !(FORM_KINDS as readonly string[]).includes(kind)) return { error: t("Choose what kind of form this is.") };
  const f = await createForm(design ? { name, design } : { name, kind: kind as FormKind });
  revalidatePath("/forms");
  return { id: f.id };
}

export async function saveFormAction(id: string, patch: FormPatch): Promise<{ ok: true } | { error: string }> {
  await needFor(id);
  const t = await getT();
  if (!isId(id)) return { error: t("This form no longer exists.") };
  try {
    await updateForm(id, { name: patch.name, content: patch.content, contentB: patch.contentB, trigger: patch.trigger, tags: patch.tags, confirm: patch.confirm });
    revalidatePath("/forms");
    return { ok: true };
  } catch (e) {
    return { error: msg(t, e) };
  }
}

export async function setFormStatusAction(id: string, status: "live" | "paused"): Promise<{ ok: true } | { error: string }> {
  await requireUser("send");
  const t = await getT();
  if (!isId(id) || (status !== "live" && status !== "paused")) return { error: t("This form no longer exists.") };
  const r = await setFormStatus(id, status);
  revalidatePath("/forms");
  revalidatePath(`/forms/${id}`);
  return r.ok ? { ok: true } : { error: t(r.error) };
}

export async function deleteFormAction(id: string): Promise<{ ok: true } | { error: string }> {
  await needFor(id);
  const t = await getT();
  if (!isId(id)) return { error: t("This form no longer exists.") };
  await deleteForm(id);
  revalidatePath("/forms");
  return { ok: true };
}

/** Products of the shop by a part of their name, to point a quiz answer at. */
export async function findProductsAction(text: string): Promise<{ id: string; name: string }[]> {
  await requireUser("view");
  if (typeof text !== "string" || !text.trim()) return [];
  return (await searchProducts(text.slice(0, 100))).slice(0, 8).map(({ id, name }) => ({ id, name }));
}

export async function addSiteAction(address: string): Promise<{ ok: true } | { error: string }> {
  await requireUser("manage");
  const t = await getT();
  const r = await addSite(typeof address === "string" ? address : "");
  revalidatePath("/forms");
  revalidatePath("/settings");
  return r.ok ? { ok: true } : { error: t(r.error) };
}

export async function removeSiteAction(host: string): Promise<{ ok: true } | { error: string }> {
  await requireUser("manage");
  const t = await getT();
  if (typeof host !== "string" || !(await listSites()).includes(host)) return { error: t("That site is not on the list.") };
  await removeSite(host);
  revalidatePath("/forms");
  revalidatePath("/settings");
  return { ok: true };
}
