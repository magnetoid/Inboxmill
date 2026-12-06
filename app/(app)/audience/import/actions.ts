"use server";

import { requireOwner } from "@/lib/session";
import { createImport, getImport, parseCsvHeader, guessMapping, type Mapping } from "@/lib/contacts/import";
import { enqueue, JOBS } from "@/lib/queue";

export async function readHeader(csv: string) {
  await requireOwner();
  const h = parseCsvHeader(csv);
  return { ...h, mapping: guessMapping(h.columns) };
}

export async function startImport(input: { fileName: string; csv: string; mapping: Mapping; consent: boolean }): Promise<{ id: string } | { error: string }> {
  await requireOwner();
  if (!input.consent) return { error: "Confirm these people agreed to receive email from you." };
  try {
    const id = await createImport(input);
    await enqueue(JOBS.importContacts, { importId: id });
    return { id };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "The import could not start." };
  }
}

export async function importProgress(id: string) {
  await requireOwner();
  return getImport(id);
}
