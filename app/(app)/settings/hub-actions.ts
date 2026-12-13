"use server";

import { revalidatePath } from "next/cache";
import { saveHubSettings } from "@/lib/hub/settings";
import { requireUser } from "@/lib/session";

export async function saveHubAction(on: boolean): Promise<{ ok: true }> {
  await requireUser("manage");
  await saveHubSettings({ on: on === true });
  revalidatePath("/settings");
  return { ok: true };
}
