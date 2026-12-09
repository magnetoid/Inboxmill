"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw, Store } from "lucide-react";
import { Dialog, field, primary, quiet } from "../forms/forms-client";
import { connectShopAction, disconnectShopAction, syncShopAction } from "./shop-actions";

export type ShopView = { platform: string; url: string; currency: string; webhooks: boolean; lastSyncAt: string | null; lastError: string | null; products: number; orders: number } | null;
const when = (iso: string) => new Date(iso).toLocaleString("en-IE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

type Platform = "woocommerce" | "shopify" | "vendure" | "medusa";
const LABEL: Record<Platform, string> = { woocommerce: "WooCommerce", shopify: "Shopify", vendure: "Vendure", medusa: "Medusa" };
const labelOf = (p: string) => LABEL[p as Platform] ?? "WooCommerce";
/** What each shop asks for, and where the owner finds it. */
const FORM: Record<Platform, { help: React.ReactNode; address: [string, string]; key?: [string, string]; secret: [string, string]; storefront?: boolean }> = {
  woocommerce: {
    help: (
      <>
        In your shop, open WooCommerce → Settings → Advanced → REST API and add a key with <span className="font-medium text-ink">Read/Write</span> access. Inboxmill only reads products and orders; it needs write access once, to ask the shop to report new orders.
      </>
    ),
    address: ["Shop address", "https://shop.example.com"],
    key: ["Consumer key", "ck_…"],
    secret: ["Consumer secret", "cs_…"],
  },
  shopify: {
    help: (
      <>
        In Shopify&apos;s Dev Dashboard (dev.shopify.com), in your store&apos;s organisation, create an app. Give it the access scopes <span className="font-medium text-ink">read_products</span>, <span className="font-medium text-ink">read_orders</span> and, for orders older than 60 days, <span className="font-medium text-ink">read_all_orders</span>. Release it, install it on your store, then copy its client ID and secret from the app&apos;s settings.
      </>
    ),
    address: ["Shop address", "your-shop.myshopify.com"],
    key: ["Client ID", ""],
    secret: ["Client secret", "shpss_…"],
  },
  vendure: {
    help: (
      <>
        Needs Vendure 3.6 or newer, with <span className="num">&apos;api-key&apos;</span> in <span className="num">authOptions.tokenMethod</span>. In the dashboard, open Settings → API Keys and add a key whose role may read the catalog and orders. Vendure does not report changes itself: Inboxmill checks every 15 minutes.
      </>
    ),
    address: ["Admin API address", "https://shop.example.com/admin-api"],
    secret: ["API key", "lookup-id:secret"],
    storefront: true,
  },
  medusa: {
    help: <>In the Medusa admin, open Settings → Secret API Keys and add one. Medusa does not report changes itself: Inboxmill checks every 15 minutes.</>,
    address: ["Medusa server address", "https://api.shop.example.com"],
    secret: ["Secret API key", "sk_…"],
    storefront: true,
  },
};

function ConnectDialog({ onClose, current }: { onClose: () => void; current: { platform: string; url: string } | null }) {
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
    <Dialog label="Connect a shop" title="Connect your shop" onClose={onClose}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const r = await connectShopAction({ platform, url, key, secret, storefront });
            if ("error" in r) return setError(r.error);
            router.refresh();
            onClose();
          });
        }}
      >
        <fieldset>
          <legend className="mb-1 block text-[13px] font-medium">Your shop runs on</legend>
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
        <p className="text-[13px] text-muted">{f.help}</p>
        <label className="block text-[13px] font-medium">
          {f.address[0]}
          <input className={`${field} mt-1`} value={url} onChange={(e) => setUrl(e.target.value)} placeholder={f.address[1]} required />
        </label>
        {f.key && (
          <label className="block text-[13px] font-medium">
            {f.key[0]}
            <input className={`${field} num mt-1`} value={key} onChange={(e) => setKey(e.target.value)} placeholder={f.key[1]} autoComplete="off" required />
          </label>
        )}
        <label className="block text-[13px] font-medium">
          {f.secret[0]}
          <input type="password" className={`${field} num mt-1`} value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={f.secret[1]} autoComplete="off" required />
        </label>
        {f.storefront && (
          <label className="block text-[13px] font-medium">
            Shop website, for product links (optional)
            <input className={`${field} mt-1`} value={storefront} onChange={(e) => setStorefront(e.target.value)} placeholder="https://shop.example.com" />
            <span className="mt-1 block text-xs font-normal text-muted">Product blocks in emails link to this address followed by /products/ and the product&apos;s handle.</span>
          </label>
        )}
        <p className="text-xs text-muted">The secret is stored encrypted and never shown again. People who buy in your shop are not added as contacts: orders are joined to contacts who subscribed with the same address.</p>
        {error && (
          <p role="alert" className="text-[13px] text-stamp">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className={quiet} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={primary} disabled={pending}>
            {pending ? "Checking the keys" : "Connect"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export function ShopPanel({ shop }: { shop: ShopView }) {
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
                {labelOf(shop.platform)}. {shop.products.toLocaleString("en-IE")} products, {shop.orders.toLocaleString("en-IE")} orders, amounts in {shop.currency}. {shop.lastSyncAt ? `Last updated ${when(shop.lastSyncAt)}.` : "The first copy is running."}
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
                    setNote("error" in r ? r.error : (r.note ?? null));
                    router.refresh();
                  })
                }
              >
                <RefreshCw size={14} /> {pending ? "Updating" : "Update now"}
              </button>
              <button type="button" className={quiet} onClick={() => setOpen(true)}>
                Change keys
              </button>
              <button
                type="button"
                className={quiet}
                disabled={pending}
                onClick={() => {
                  if (!confirm("Disconnect the shop? Orders and products already copied stay, but nothing new arrives.")) return;
                  start(async () => {
                    await disconnectShopAction();
                    setNote(null);
                    router.refresh();
                  });
                }}
              >
                Disconnect
              </button>
            </div>
          </div>
          {shop.lastError && (
            <p role="alert" className="mt-3 text-[13px] text-stamp">
              The last update failed: {shop.lastError} Inboxmill tries again every 15 minutes.
            </p>
          )}
          {!shop.webhooks &&
            (shop.platform === "vendure" || shop.platform === "medusa" ? (
              <p className="mt-3 text-[13px] text-muted">{labelOf(shop.platform)} does not report changes itself, so new orders arrive with the 15-minute update.</p>
            ) : (
              <p className="mt-3 text-[13px] text-muted">The shop does not report changes itself (the key may not create webhooks, or the shop cannot reach this address). New orders arrive with the 15-minute update instead.</p>
            ))}
          {note && <p className="mt-3 text-[13px]" aria-live="polite">{note}</p>}
        </>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="max-w-xl text-[13px] text-muted">Connect your WooCommerce, Shopify, Vendure or Medusa shop to see what contacts bought, build filters on orders and spending, and see what each campaign earned.</p>
          <button type="button" className={primary} onClick={() => setOpen(true)}>
            <Store size={15} /> Connect a shop
          </button>
        </div>
      )}
      {open && <ConnectDialog onClose={() => setOpen(false)} current={shop ? { platform: shop.platform, url: shop.url } : null} />}
    </div>
  );
}
