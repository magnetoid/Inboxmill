"use client";

import { useConfirm } from "@/components/confirm";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw, Store } from "lucide-react";
import { Dialog, field, primary, quiet } from "../forms/forms-client";
import { connectShopAction, disconnectShopAction, syncShopAction } from "./shop-actions";
import { useFormat, useT } from "@/components/i18n";
import { m, type T } from "@/lib/i18n/translate";

export type ShopView = { platform: string; url: string; currency: string; webhooks: boolean; lastSyncAt: string | null; lastError: string | null; products: number; orders: number } | null;

type Platform = "woocommerce" | "shopify" | "vendure" | "medusa" | "payload";
const LABEL: Record<Platform, string> = { woocommerce: "WooCommerce", shopify: "Shopify", vendure: "Vendure", medusa: "Medusa", payload: "Payload" };
const labelOf = (p: string) => LABEL[p as Platform] ?? "WooCommerce";
/** What each shop asks for, and where the owner finds it. */
const strong = (c: React.ReactNode[]) => <span className="font-medium text-ink">{c}</span>;
const code = (c: React.ReactNode[]) => <span className="num">{c}</span>;
/** Field labels are marked for translation; the second of each pair is an example value. */
const FORM: Record<Platform, { help: (t: T) => React.ReactNode; address: [string, string]; key?: [string, string]; /** The second field may stay empty. */ keyOptional?: boolean; secret: [string, string]; storefront?: boolean }> = {
  woocommerce: {
    help: (t) =>
      t.rich("In your shop, open WooCommerce → Settings → Advanced → REST API and add a key with <b>Read/Write</b> access. Inboxmill only reads products and orders; it needs write access once, to ask the shop to report new orders.", { b: strong }),
    address: [m("Shop address"), "https://shop.example.com"],
    key: [m("Consumer key"), "ck_…"],
    secret: [m("Consumer secret"), "cs_…"],
  },
  shopify: {
    help: (t) =>
      t.rich(
        "In Shopify's Dev Dashboard (dev.shopify.com), in your store's organisation, create an app. Give it the access scopes <b>read_products</b>, <b>read_orders</b> and, for orders older than 60 days, <b>read_all_orders</b>. Release it, install it on your store, then copy its client ID and secret from the app's settings.",
        { b: strong },
      ),
    address: [m("Shop address"), "your-shop.myshopify.com"],
    key: [m("Client ID"), ""],
    secret: [m("Client secret"), "shpss_…"],
  },
  vendure: {
    help: (t) =>
      t.rich(
        "Needs Vendure 3.6 or newer, with <code>{value}</code> in <code>authOptions.tokenMethod</code>. In the dashboard, open Settings → API Keys and add a key whose role may read the catalog and orders. Vendure does not report changes itself: Inboxmill checks every 15 minutes.",
        { value: "'api-key'", code },
      ),
    address: [m("Admin API address"), "https://shop.example.com/admin-api"],
    secret: [m("API key"), "lookup-id:secret"],
    storefront: true,
  },
  medusa: {
    help: (t) => t("In the Medusa admin, open Settings → Secret API Keys and add one. Medusa does not report changes itself: Inboxmill checks every 15 minutes."),
    address: [m("Medusa server address"), "https://api.shop.example.com"],
    secret: [m("Secret API key"), "sk_…"],
    storefront: true,
  },
  payload: {
    help: (t) =>
      t.rich("For a website made with Payload CMS and its ecommerce plugin. Turn on API keys for your users collection (<c>useAPIKey: true</c>), then open an admin user in Payload and make a key. Inboxmill only reads, and checks every 15 minutes.", { c: code }),
    address: [m("Website address"), "https://shop.example.com"],
    key: [m("Collection the key belongs to (users, if left empty)"), "users"],
    keyOptional: true,
    secret: [m("API key"), "…"],
    storefront: true,
  },
};

function ConnectDialog({ onClose, current }: { onClose: () => void; current: { platform: string; url: string } | null }) {
  const t = useT();
  const router = useRouter();
  const [platform, setPlatform] = useState<Platform>((current?.platform as Platform) in LABEL ? (current!.platform as Platform) : "woocommerce");
  const [url, setUrl] = useState(current?.url ?? "");
  const [key, setKey] = useState("");
  const [secret, setSecret] = useState("");
  const [storefront, setStorefront] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const f = FORM[platform];
  return (
    <Dialog label={t("Connect a shop")} title={t("Connect your shop")} onClose={onClose}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const r = await connectShopAction({ platform, url, key, secret, storefront });
            if ("error" in r) return setError(t(r.error));
            router.refresh();
            onClose();
          });
        }}
      >
        <fieldset>
          <legend className="mb-1 block text-[13px] font-medium">{t("Your shop runs on")}</legend>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {(Object.keys(LABEL) as Platform[]).map((p) => (
              <label key={p} className="flex cursor-pointer items-center gap-2 rounded-lg border border-line px-3 py-2 text-[13px] font-medium has-[:checked]:border-blue has-[:checked]:bg-blue-soft">
                <input
                  type="radio"
                  name="platform"
                  value={p}
                  checked={platform === p}
                  onChange={() => {
                    setPlatform(p);
                    setError(null);
                  }}
                  className="accent-blue"
                />
                {LABEL[p]}
              </label>
            ))}
          </div>
        </fieldset>
        <p className="text-[13px] text-muted">{f.help(t)}</p>
        <label className="block text-[13px] font-medium">
          {t(f.address[0])}
          <input className={`${field} mt-1`} value={url} onChange={(e) => setUrl(e.target.value)} placeholder={f.address[1]} required />
        </label>
        {f.key && (
          <label className="block text-[13px] font-medium">
            {t(f.key[0])}
            <input className={`${field} num mt-1`} value={key} onChange={(e) => setKey(e.target.value)} placeholder={f.key[1]} autoComplete="off" required={!f.keyOptional} />
          </label>
        )}
        <label className="block text-[13px] font-medium">
          {t(f.secret[0])}
          <input type="password" className={`${field} num mt-1`} value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={f.secret[1]} autoComplete="off" required />
        </label>
        {f.storefront && (
          <label className="block text-[13px] font-medium">
            {t("Shop website, for product links (optional)")}
            <input className={`${field} mt-1`} value={storefront} onChange={(e) => setStorefront(e.target.value)} placeholder={FORM.woocommerce.address[1]} />
            <span className="mt-1 block text-xs font-normal text-muted">{t("Product blocks in emails link to this address followed by /products/ and the product's handle.")}</span>
          </label>
        )}
        <p className="text-xs text-muted">{t("The secret is stored encrypted and never shown again. People who buy in your shop are not added as contacts: orders are joined to contacts who subscribed with the same address.")}</p>
        {error && (
          <p role="alert" className="text-[13px] text-stamp">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className={quiet} onClick={onClose}>
            {t("Cancel")}
          </button>
          <button type="submit" className={primary} disabled={pending}>
            {pending ? t("Checking the keys") : t("Connect")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export function ShopPanel({ shop }: { shop: ShopView }) {
  const t = useT();
  const ask = useConfirm();
  const f = useFormat();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <div className="px-5 pb-5 pt-2">
      {shop ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate font-medium">{shop.url}</p>
              <p className="text-xs text-muted">
                {t("{platform}. {products, plural, one {# product} other {# products}}, {orders, plural, one {# order} other {# orders}}, amounts in {currency}.", { platform: labelOf(shop.platform), products: shop.products, orders: shop.orders, currency: shop.currency })}{" "}
                {shop.lastSyncAt ? t("Last updated {when}.", { when: f.dateTime(shop.lastSyncAt) }) : t("The first copy is running.")}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className={quiet}
                disabled={pending}
                onClick={() =>
                  start(async () => {
                    const r = await syncShopAction();
                    setNote("error" in r ? t(r.error) : (r.note ?? null));
                    router.refresh();
                  })
                }
              >
                <RefreshCw size={14} /> {pending ? t("Updating") : t("Update now")}
              </button>
              <button type="button" className={quiet} onClick={() => setOpen(true)}>
                {t("Change keys")}
              </button>
              <button
                type="button"
                className={quiet}
                disabled={pending}
                onClick={async () => {
                  if (!(await ask(t("Disconnect the shop? Orders and products already copied stay, but nothing new arrives."), t("Disconnect")))) return;
                  start(async () => {
                    await disconnectShopAction();
                    setNote(null);
                    router.refresh();
                  });
                }}
              >
                {t("Disconnect")}
              </button>
            </div>
          </div>
          {shop.lastError && (
            <p role="alert" className="mt-3 text-[13px] text-stamp">
              {t("The last update failed: {error} Inboxmill tries again every 15 minutes.", { error: t(shop.lastError) })}
            </p>
          )}
          {!shop.webhooks &&
            (["vendure", "medusa", "payload"].includes(shop.platform) ? (
              <p className="mt-3 text-[13px] text-muted">{t("{platform} does not report changes itself, so new orders arrive with the 15-minute update.", { platform: labelOf(shop.platform) })}</p>
            ) : (
              <p className="mt-3 text-[13px] text-muted">{t("The shop does not report changes itself (the key may not create webhooks, or the shop cannot reach this address). New orders arrive with the 15-minute update instead.")}</p>
            ))}
          {note && <p className="mt-3 text-[13px]" aria-live="polite">{note}</p>}
        </>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="max-w-xl text-[13px] text-muted">{t("Connect your WooCommerce, Shopify, Vendure, Medusa or Payload shop to see what contacts bought, build filters on orders and spending, and see what each campaign earned.")}</p>
          <button type="button" className={primary} onClick={() => setOpen(true)}>
            <Store size={15} /> {t("Connect a shop")}
          </button>
        </div>
      )}
      {open && <ConnectDialog onClose={() => setOpen(false)} current={shop ? { platform: shop.platform, url: shop.url } : null} />}
    </div>
  );
}
