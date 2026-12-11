import { eq } from "drizzle-orm";
import { db } from "@/db";
import { settings } from "@/db/schema";
import { brandSchema, NO_BRAND, type Brand } from "./theme";
import { m } from "@/lib/i18n/translate";

export async function getBrand(): Promise<Brand> {
  const [row] = await db.select().from(settings).where(eq(settings.key, "brand"));
  return brandSchema.safeParse(row?.value ?? {}).data ?? NO_BRAND;
}

export async function saveBrand(raw: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
  const b = brandSchema.safeParse(raw);
  if (!b.success) return { ok: false, error: m("Check the colours and the logo address.") };
  await db.insert(settings).values({ key: "brand", value: b.data }).onConflictDoUpdate({ target: settings.key, set: { value: b.data } });
  return { ok: true };
}
