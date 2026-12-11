"use server";

import { revalidatePath } from "next/cache";
import { recordAudit } from "@/lib/audit";
import { getT, setCustomerLocale, setMyLocale } from "@/lib/i18n/server";
import { isLocale } from "@/lib/i18n/locales";
import { requireUser } from "@/lib/session";

/** Anyone may choose the language they read the app in. The customer language is the owner's or an admin's to change. */
export async function saveLanguagesAction(input: { mine: string; customer?: string }): Promise<{ ok: true } | { error: string }> {
  const me = await requireUser("view");
  const t = await getT();
  if (input.mine !== "browser" && !isLocale(input.mine)) return { error: t("Choose a language.") };
  if (input.customer !== undefined) {
    if (!isLocale(input.customer)) return { error: t("Choose a language.") };
    await requireUser("manage");
    await setCustomerLocale(input.customer);
    await recordAudit({ kind: "user", id: me.id }, "settings.languages", input.customer, `Customer language: ${input.customer}`);
  }
  await setMyLocale(me.id, input.mine === "browser" ? null : input.mine);
  revalidatePath("/", "layout");
  return { ok: true };
}
