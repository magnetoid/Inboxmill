"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { connect, disconnect } from "@/lib/connectors/registry";
import { getT } from "@/lib/i18n/server";
import { m } from "@/lib/i18n/translate";
import { requireUser } from "@/lib/session";

type Result = { ok: true } | { error: string };

export async function connectAction(id: string, values: Record<string, string>): Promise<Result> {
  const owner = await requireUser("manage");
  const input = z.object({ id: z.string().max(50), values: z.record(z.string(), z.string().max(2000)) }).safeParse({ id, values });
  if (!input.success) return { error: m("Check the values and try again.") };
  const r = await connect(input.data.id, input.data.values, { kind: "user", id: owner.id }, await getT());
  revalidatePath("/settings");
  return r.ok ? { ok: true } : { error: r.error };
}

export async function disconnectAction(id: string): Promise<Result> {
  const owner = await requireUser("manage");
  await disconnect(String(id), { kind: "user", id: owner.id });
  revalidatePath("/settings");
  return { ok: true };
}
