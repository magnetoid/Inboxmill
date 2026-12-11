"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/session";
import { connectShop, disconnectShop } from "@/lib/shop/connection";
import { syncShop } from "@/lib/shop/sync";
import { enqueue, JOBS } from "@/lib/queue";

type Result = { ok: true; note?: string } | { error: string };

export async function connectShopAction(input: { platform?: string; url: string; key?: string; secret: string; storefront?: string }): Promise<Result> {
  await requireUser("manage");
  const s = (v: unknown) => String(v ?? "").slice(0, 2000);
  const r = await connectShop({ platform: s(input?.platform), url: s(input?.url), key: s(input?.key), secret: s(input?.secret), storefront: s(input?.storefront) });
  revalidatePath("/settings");
  return r.ok ? { ok: true } : { error: r.error };
}

/** Copies a first part at once so the owner sees something, and leaves the rest to the worker. */
export async function syncShopAction(): Promise<Result> {
  await requireUser("manage");
  const r = await syncShop({ maxPages: 3 });
  if (r.ok && r.more) await enqueue(JOBS.shopSync, {}).catch(() => {});
  revalidatePath("/settings");
  if (!r.ok) return { error: r.error };
  return { ok: true, note: r.more ? "Copying. The rest follows in the background." : `Up to date. ${r.products} products and ${r.orders} orders were new or changed.` };
}

export async function disconnectShopAction(): Promise<Result> {
  await requireUser("manage");
  await disconnectShop();
  revalidatePath("/settings");
  return { ok: true };
}
