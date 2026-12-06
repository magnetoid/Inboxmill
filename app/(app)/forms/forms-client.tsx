"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Code2, Copy, Plus, X } from "lucide-react";
import { addSiteAction, createFormAction, removeSiteAction } from "./actions";

export const field = "h-9 w-full rounded-lg border border-line bg-surface px-3 text-[13px]";
export const quiet = "inline-flex h-9 items-center gap-1.5 rounded-lg border border-line px-3.5 text-[13px] font-semibold hover:bg-mist disabled:opacity-50";
export const primary = "inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue px-3.5 text-[13px] font-semibold text-white hover:bg-[#1b39c4] disabled:opacity-50";

export const KIND_LABEL: Record<string, string> = { popup: "Popup", slide_in: "Slide-in", bar: "Bar", embedded: "Embedded" };
const KIND_HELP: Record<string, string> = {
  popup: "Opens in the middle of the page, over everything else.",
  slide_in: "A small box that slides into the bottom corner.",
  bar: "A strip along the bottom of the page.",
  embedded: "Sits inside the page where you place it, for example in the footer.",
};

export function Dialog({ label, title, onClose, wide, children }: { label: string; title: string; onClose: () => void; wide?: boolean; children: React.ReactNode }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-20 grid place-items-center overflow-y-auto bg-ink/40 p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={label} onClick={(e) => e.stopPropagation()} className={`w-full ${wide ? "max-w-2xl" : "max-w-lg"} space-y-4 rounded-2xl bg-surface p-6 shadow-xl`}>
        <div className="flex items-center justify-between">
          <h2 className="font-display text-xl font-semibold">{title}</h2>
          <button type="button" aria-label="Close" onClick={onClose} className="grid h-8 w-8 place-items-center rounded-lg hover:bg-mist">
            <X size={16} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function NewFormButton() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <button onClick={() => setOpen(true)} className={primary}>
        <Plus size={15} /> New form
      </button>
      {open && (
        <Dialog label="New form" title="New form" onClose={() => setOpen(false)}>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              start(async () => {
                const r = await createFormAction(String(data.get("name") ?? ""), String(data.get("kind") ?? ""));
                if ("error" in r) setError(r.error);
                else router.push(`/forms/${r.id}`);
              });
            }}
          >
            <label className="block">
              <span className="mb-1 block text-[13px] font-medium">Name</span>
              <input name="name" autoFocus placeholder="Welcome popup" className={field} />
              <span className="mt-1 block text-xs text-muted">Only you see this name.</span>
            </label>
            <fieldset className="space-y-2">
              <legend className="mb-1 text-[13px] font-medium">Kind</legend>
              {Object.keys(KIND_LABEL).map((k, i) => (
                <label key={k} className="flex items-start gap-2 text-[13px]">
                  <input type="radio" name="kind" value={k} defaultChecked={i === 0} className="mt-0.5 accent-blue" />
                  <span>
                    <span className="font-medium">{KIND_LABEL[k]}</span>
                    <span className="block text-xs text-muted">{KIND_HELP[k]}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            {error && <p role="alert" className="text-[13px] text-stamp">{error}</p>}
            <div className="flex gap-2">
              <button disabled={pending} className={primary}>{pending ? "Creating" : "Create and edit"}</button>
              <button type="button" onClick={() => setOpen(false)} className={quiet}>Cancel</button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  );
}

export function CopyBox({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div>
      <p className="mb-1 text-[13px] font-medium">{label}</p>
      <div className="flex gap-2">
        <textarea readOnly aria-label={label} value={text} rows={text.split("\n").length} onFocus={(e) => e.currentTarget.select()} className="num w-full resize-none rounded-lg border border-line bg-mist px-3 py-2 text-xs" />
        <button
          type="button"
          className={quiet}
          onClick={() => navigator.clipboard?.writeText(text).then(() => (setCopied(true), setTimeout(() => setCopied(false), 2000)))}
        >
          <Copy size={14} /> {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </div>
  );
}

function Sites({ sites }: { sites: string[] }) {
  const router = useRouter();
  const [address, setAddress] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const run = (fn: () => Promise<{ ok: true } | { error: string }>) =>
    start(async () => {
      const r = await fn();
      setError("error" in r ? r.error : null);
      if ("ok" in r) setAddress("");
      router.refresh();
    });
  return (
    <div className="rounded-xl bg-mist p-4 text-[13px]">
      <p className="font-semibold">Your shop's address</p>
      <p className="mt-1 text-muted">Inboxmill records activity only from the sites you name here. Links in your emails tell only these sites who clicked.</p>
      {sites.length > 0 && (
        <ul className="mt-3 space-y-1.5">
          {sites.map((h) => (
            <li key={h} className="flex items-center justify-between gap-3 rounded-lg bg-surface px-3 py-1.5">
              <span className="truncate font-medium">{h}</span>
              <button type="button" disabled={busy} onClick={() => run(() => removeSiteAction(h))} className="text-muted hover:text-stamp" aria-label={`Remove ${h}`}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="mt-3 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => addSiteAction(address));
        }}
      >
        <input aria-label="Site address" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="shop.example.com" className={field} />
        <button type="submit" disabled={busy || !address.trim()} className={`${quiet} shrink-0 bg-surface`}>
          Add site
        </button>
      </form>
      {error && <p className="mt-2 text-stamp">{error}</p>}
      {!sites.length && !error && <p className="mt-2 text-muted">Until you add a site, forms still show but no activity is recorded.</p>}
    </div>
  );
}

export function InstallButton({ appUrl, seen, sites }: { appUrl: string; seen: { hosts: string[]; last: string | null }; sites: string[] }) {
  const [open, setOpen] = useState(false);
  const tag = `<script async src="${appUrl}/s.js"></script>`;
  return (
    <>
      <button onClick={() => setOpen(true)} className={quiet}>
        <Code2 size={15} /> Add to your site
      </button>
      {open && (
        <Dialog label="Add to your site" title="Add Inboxmill to your site" onClose={() => setOpen(false)} wide>
          <p className="text-[13px] text-muted">Paste this once into every page of your shop, just before the closing body tag. It shows your live forms and records what visitors look at.</p>
          <CopyBox label="The script" text={tag} />
          <Sites sites={sites} />
          <div className="rounded-xl bg-mist p-4 text-[13px]">
            <p className="font-semibold">Cookies and consent</p>
            <p className="mt-1 text-muted">
              Forms show straight away. Recording what a visitor looks at uses a cookie, so it starts only after your cookie banner tells Inboxmill the visitor agreed:
            </p>
            <div className="mt-3">
              <CopyBox label="Call this when the visitor agrees" text={`window.inboxmill = window.inboxmill || [];\nwindow.inboxmill.push(["consent", true]);`} />
            </div>
            <p className="mt-3 text-muted">If your shop needs no consent for this, use this tag instead and recording starts at once:</p>
            <div className="mt-2">
              <CopyBox label="Script without waiting for consent" text={`<script async src="${appUrl}/s.js" data-consent="granted"></script>`} />
            </div>
          </div>
          <p className="text-[13px]">
            {seen.hosts.length ? (
              <>
                <span className="font-semibold text-leaf">Recording works.</span> Seen on {seen.hosts.join(", ")}
                {seen.last ? `, last activity ${new Date(seen.last).toLocaleString("en-IE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : ""}.
              </>
            ) : (
              <span className="text-muted">No activity has arrived from your sites yet. It shows here once a visitor has agreed to cookies.</span>
            )}
          </p>
        </Dialog>
      )}
    </>
  );
}
