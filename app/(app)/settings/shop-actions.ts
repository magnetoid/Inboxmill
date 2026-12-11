"use server";

import { revalidatePath } from "next/cache";
import { getT } from "@/lib/i18n/server";
import type { T } from "@/lib/i18n/translate";
import { requireUser } from "@/lib/session";
import { connectShop, disconnectShop } from "@/lib/shop/connection";
import { syncShop } from "@/lib/shop/sync";
import { enqueue, JOBS } from "@/lib/queue";

type Result = { ok: true; note?: string } | { error: string };

/** A refusal in the reader's language. The shop code words them in English; the ones that carry a value are matched here. */
function words(t: T, error: string): string {
  const site = /^The shop's own website: ([\s\S]*)$/.exec(error);
  if (site) return t("The shop's own website: {error}", { error: words(t, site[1]) });
  const address = /^Enter your shop's address, for example (.+)\.$/.exec(error);
  if (address) return t("Enter your shop's address, for example {example}.", { example: address[1] });
  return t(error);
}

export async function connectShopAction(input: { platform?: string; url: string; key?: string; secret: string; storefront?: string }): Promise<Result> {
  await requireUser("manage");
  const s = (v: unknown) => String(v ?? "").slice(0, 2000);
  const r = await connectShop({ platform: s(input?.platform), url: s(input?.url), key: s(input?.key), secret: s(input?.secret), storefront: s(input?.storefront) });
  revalidatePath("/settings");
  return r.ok ? { ok: true } : { error: words(await getT(), r.error) };
}

/** Copies a first part at once so the owner sees something, and leaves the rest to the worker. */
export async function syncShopAction(): Promise<Result> {
  await requireUser("manage");
  const r = await syncShop({ maxPages: 3 });
  if (r.ok && r.more) await enqueue(JOBS.shopSync, {}).catch(() => {});
  revalidatePath("/settings");
  if (!r.ok) return { error: words(await getT(), r.error) };
  const t = await getT();
  return {
    ok: true,
    note: r.more
      ? t("Copying. The rest follows in the background.")
      : t("Up to date. {products, plural, one {# product} other {# products}} and {orders, plural, one {# order} other {# orders}} were new or changed.", { products: r.products, orders: r.orders }),
  };
}

export async function disconnectShopAction(): Promise<Result> {
  await requireUser("manage");
  await disconnectShop();
  revalidatePath("/settings");
  return { ok: true };
}
