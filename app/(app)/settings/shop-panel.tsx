"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw, Store } from "lucide-react";
import { Dialog, field, primary, quiet } from "../forms/forms-client";
import { connectShopAction, disconnectShopAction, syncShopAction } from "./shop-actions";

export type ShopView = { url: string; currency: string; webhooks: boolean; lastSyncAt: string | null; lastError: string | null; products: number; orders: number } | null;
const when = (iso: string) => new Date(iso).toLocaleString("en-IE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function ConnectDialog({ onClose, current }: { onClose: () => void; current: string }) {
  const router = useRouter();
  const [url, setUrl] = useState(current);
  const [key, setKey] = useState("");
  const [secret, setSecret] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <Dialog label="Connect a shop" title="Connect your WooCommerce shop" onClose={onClose}>
      <p className="text-[13px] text-muted">
        In your shop, open WooCommerce → Settings → Advanced → REST API and add a key with <span className="font-medium text-ink">Read/Write</span> access. Inboxmill only reads products and orders; it needs write access once, to ask the shop to report
        new orders.
      </p>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const r = await connectShopAction({ url, key, secret });
            if ("error" in r) return setError(r.error);
            router.refresh();
            onClose();
          });
        }}
      >
        <label className="block text-[13px] font-medium">
          Shop address
          <input className={`${field} mt-1`} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://shop.example.com" required />
        </label>
        <label className="block text-[13px] font-medium">
          Consumer key
          <input className={`${field} num mt-1`} value={key} onChange={(e) => setKey(e.target.value)} placeholder="ck_…" autoComplete="off" required />
        </label>
        <label className="block text-[13px] font-medium">
          Consumer secret
          <input type="password" className={`${field} num mt-1`} value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="cs_…" autoComplete="off" required />
        </label>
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
                WooCommerce. {shop.products.toLocaleString("en-IE")} products, {shop.orders.toLocaleString("en-IE")} orders, amounts in {shop.currency}. {shop.lastSyncAt ? `Last updated ${when(shop.lastSyncAt)}.` : "The first copy is running."}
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
          {!shop.webhooks && <p className="mt-3 text-[13px] text-muted">The shop does not report changes itself (the key may not create webhooks, or the shop cannot reach this address). New orders arrive with the 15-minute update instead.</p>}
          {note && <p className="mt-3 text-[13px]" aria-live="polite">{note}</p>}
        </>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="max-w-xl text-[13px] text-muted">Connect your WooCommerce shop to see what contacts bought, build filters on orders and spending, and see what each campaign earned.</p>
          <button type="button" className={primary} onClick={() => setOpen(true)}>
            <Store size={15} /> Connect a shop
          </button>
        </div>
      )}
      {open && <ConnectDialog onClose={() => setOpen(false)} current={shop?.url ?? ""} />}
    </div>
  );
}
