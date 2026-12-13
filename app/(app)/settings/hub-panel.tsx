"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useT } from "@/components/i18n";
import { CopyBox, Dialog, primary, quiet } from "../forms/forms-client";
import { saveHubAction } from "./hub-actions";

type View = { on: boolean; /** The page's address. */ url: string; /** A mail provider is connected, for the codes. */ mail: boolean; /** The site script has an address to work on. */ site: boolean; lists: number; wished: { name: string; people: number }[] };
const WISH_PLACE = "<div data-inboxmill-wish></div>";

/** The customers' own page, and the wish list button that fills it. */
export function HubPanel({ view }: { view: View }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <div className="p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-[60ch] text-[13.5px] text-muted">
          {view.on
            ? t("Customers see their orders, wish list and email choices at {url}. They sign in with a code we send them, without a password.", { url: view.url })
            : t("A page where your customers see their orders, their wish list and what they can review, without a password. It also turns on the wish list button for your shop.")}
        </p>
        <button type="button" className={quiet} onClick={() => setOpen(true)} aria-label={t("Change the customer page")}>
          {view.on ? t("Change") : t("Set up")}
        </button>
      </div>
      {view.wished.length > 0 && (
        <div className="mt-4 border-t border-line pt-4 text-[13px]">
          <p className="font-medium">{t("Most wished for")}</p>
          <ul className="mt-1.5 space-y-1">
            {view.wished.map((w) => (
              <li key={w.name} className="flex justify-between gap-4">
                <span className="min-w-0 truncate">{w.name}</span>
                <span className="num shrink-0 text-muted">{t("{n, plural, one {# person} other {# people}}", { n: w.people })}</span>
              </li>
            ))}
          </ul>
          <p className="mt-1.5 text-xs text-muted">{t("{n, plural, one {# wish list} other {# wish lists}} in all.", { n: view.lists })}</p>
        </div>
      )}
      {open && <HubDialog view={view} onClose={() => setOpen(false)} />}
    </div>
  );
}

function HubDialog({ view, onClose }: { view: View; onClose: () => void }) {
  const t = useT();
  const router = useRouter();
  const [on, setOn] = useState(view.on);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <Dialog label={t("Customer page")} title={t("Customer page")} onClose={onClose} wide>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          start(async () => {
            try {
              await saveHubAction(on);
              router.refresh();
              onClose();
            } catch {
              setError(t("Something went wrong. Try again."));
            }
          });
        }}
      >
        <label className="flex items-start gap-2 text-[13px]">
          <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} className="mt-0.5 h-4 w-4 accent-blue" />
          <span>
            <span className="font-medium">{t("Customers can open their page")}</span>
            <span className="block text-xs text-muted">{t("While this is off, the page and the wish list buttons do not work, and lists people made are kept.")}</span>
          </span>
        </label>
        {on && !view.mail && <p className="rounded-xl bg-wheat-soft px-3 py-2.5 text-[13px]">{t("Connect a mail provider first: without it nobody gets the code to sign in.")}</p>}
        <div>
          <CopyBox label={t("The page. Link to it from your shop, for example in the footer")} text={view.url} />
          <p className="mt-1 text-xs text-muted">{t.rich("In emails, a button with the link <c>{tag}</c> opens each person's own page. From there they see their wish list; for their orders we first send a code, because emails get forwarded.", { tag: "{{account_url}}", c: (c) => <code className="num text-ink">{c}</code> })}</p>
        </div>
        <div>
          <CopyBox label={t("The wish list button, for your product page")} text={WISH_PLACE} />
          <p className="mt-1 text-xs text-muted">{t.rich("In a list of products, name each one by its SKU and show only the heart: <c>{code}</c>", { code: '<div data-inboxmill-wish="icon" data-product="SKU"></div>', c: (c) => <code className="num text-ink">{c}</code> })}</p>
          {!view.site && <p className="mt-1 text-xs text-stamp">{t("The button needs the site script. Set it up above, under Site tracking and popups.")}</p>}
        </div>
        {error && <p role="alert" className="text-[13px] text-stamp">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className={quiet} onClick={onClose}>{t("Cancel")}</button>
          <button type="submit" className={primary} disabled={pending}>{pending ? t("Saving") : t("Save")}</button>
        </div>
      </form>
    </Dialog>
  );
}
