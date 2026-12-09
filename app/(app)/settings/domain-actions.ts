"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireOwner } from "@/lib/session";
import { addDomain, recheckDomain, removeDomain } from "@/lib/domains/service";

type R = { ok: true } | { error: string };
const id = z.string().uuid();

export async function addDomainAction(name: string, selector: string): Promise<R> {
  await requireOwner();
  try {
    await addDomain({ name: String(name).slice(0, 300), selector: String(selector).slice(0, 100) });
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Could not add the domain." };
  }
  revalidatePath("/settings");
  return { ok: true };
}

export async function recheckDomainAction(domainId: string): Promise<R> {
  await requireOwner();
  if (!id.safeParse(domainId).success || !(await recheckDomain(domainId))) return { error: "That domain is no longer on the list." };
  revalidatePath("/settings");
  return { ok: true };
}

export async function removeDomainAction(domainId: string): Promise<R> {
  await requireOwner();
  if (id.safeParse(domainId).success) await removeDomain(domainId);
  revalidatePath("/settings");
  return { ok: true };
}
