"use server";

import { requireUser } from "@/lib/session";
import { createImport, getImport, parseCsvHeader, guessMapping, type Mapping } from "@/lib/contacts/import";
import { enqueue, JOBS } from "@/lib/queue";
import { getT } from "@/lib/i18n/server";

export async function readHeader(csv: string) {
  await requireUser("edit");
  const h = parseCsvHeader(csv);
  return { ...h, mapping: guessMapping(h.columns) };
}

export async function startImport(input: { fileName: string; csv: string; mapping: Mapping; consent: boolean }): Promise<{ id: string } | { error: string }> {
  await requireUser("edit");
  const t = await getT();
  if (!input.consent) return { error: t("Confirm these people agreed to receive email from you.") };
  try {
    const id = await createImport(input);
    await enqueue(JOBS.importContacts, { importId: id });
    return { id };
  } catch (e) {
    return { error: e instanceof Error ? t(e.message) : t("The import could not start.") };
  }
}

export async function importProgress(id: string) {
  await requireUser("edit");
  return getImport(id);
}
