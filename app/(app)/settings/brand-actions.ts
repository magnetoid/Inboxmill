"use server";

import { revalidatePath } from "next/cache";
import { saveBrand } from "@/lib/email/brand";
import type { Brand } from "@/lib/email/theme";
import { requireUser } from "@/lib/session";

export async function saveBrandAction(brand: Brand): Promise<{ ok: true } | { error: string }> {
  await requireUser("manage");
  const r = await saveBrand(brand);
  revalidatePath("/settings");
  return r.ok ? r : { error: r.error };
}
