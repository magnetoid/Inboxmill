"use server";

import { revalidatePath } from "next/cache";
import { desc } from "drizzle-orm";
import { db } from "@/db";
import { products } from "@/db/schema";
import { requireOwner } from "@/lib/session";
import { countRecipients, parseFilter } from "@/lib/contacts/filter";
import { deleteSavedFilter, upsertSavedFilter } from "@/lib/contacts/saved-filters";
import {
  deleteContact,
  normalizeEmail,
  setStatus,
  setTags,
  updateContactDetails,
  upsertContact,
  INVALID_EMAIL,
  type ContactStatus,
} from "@/lib/contacts/service";

export type ActionResult = { ok: true; id?: string } | { error: string } | undefined;

const splitTags = (s: string) => s.split(/[,;]/).map((t) => t.trim()).filter(Boolean);
const message = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again.");

export async function saveContact(_: ActionResult, form: FormData): Promise<ActionResult> {
  await requireOwner();
  const id = String(form.get("id") ?? "");
  const firstName = String(form.get("firstName") ?? "");
  const lastName = String(form.get("lastName") ?? "");
  const tags = splitTags(String(form.get("tags") ?? ""));
  try {
    if (id) {
      await updateContactDetails(id, { firstName, lastName });
      await setTags(id, tags);
      revalidatePath("/audience");
      return { ok: true, id };
    }
    const email = normalizeEmail(String(form.get("email") ?? ""));
    if (!email) return { error: INVALID_EMAIL };
    const { contact } = await upsertContact({ email, firstName, lastName, tags });
    revalidatePath("/audience");
    return { ok: true, id: contact.id };
  } catch (e) {
    return { error: message(e) };
  }
}

export async function removeContact(id: string) {
  await requireOwner();
  await deleteContact(id);
  revalidatePath("/audience");
}

export async function changeStatus(id: string, status: ContactStatus): Promise<ActionResult> {
  await requireOwner();
  try {
    await setStatus(id, status, { byOwner: true });
    revalidatePath("/audience");
    return { ok: true };
  } catch (e) {
    return { error: message(e) };
  }
}

export async function saveFilter(input: { id?: string; name: string; filter: unknown }): Promise<ActionResult> {
  await requireOwner();
  const name = input.name.trim();
  if (!name) return { error: "Give the filter a name." };
  let filter;
  try {
    filter = parseFilter(input.filter);
  } catch {
    return { error: "This filter is not valid." };
  }
  const id = await upsertSavedFilter({ id: input.id, name, filter });
  revalidatePath("/audience");
  return { ok: true, id };
}

export async function removeFilter(id: string) {
  await requireOwner();
  await deleteSavedFilter(id);
  revalidatePath("/audience");
}

export async function previewCount(filter: unknown): Promise<number> {
  await requireOwner();
  return countRecipients(filter === null ? null : parseFilter(filter));
}

/** Products for the "bought a product" condition: the 2,000 most recently changed. */
export async function productOptions(): Promise<{ id: string; name: string }[]> {
  await requireOwner();
  const rows = await db.select({ id: products.externalId, name: products.name }).from(products).orderBy(desc(products.updatedAt)).limit(2000);
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}
