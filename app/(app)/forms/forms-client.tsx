"use client";

import { useLayoutEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Code2, Copy, Plus, X } from "lucide-react";
import { field, primary, quiet } from "./styles";
import { addSiteAction, createFormAction, removeSiteAction } from "./actions";
import { useConfirm } from "@/components/confirm";
import { useFormat, useT } from "@/components/i18n";
import { watchFields, type Field } from "@/components/watch-fields";
import { m } from "@/lib/i18n/translate";
import { KIND_LABEL } from "@/lib/site/form-content";
import { FORM_DESIGNS, type FormDesign } from "@/lib/site/form-designs";

export { field, primary, quiet, KIND_LABEL };

const KIND_HELP: Record<string, string> = {
  popup: m("Opens in the middle of the page, over everything else."),
  slide_in: m("A small box that slides into the bottom corner."),
  bar: m("A strip along the bottom of the page."),
  embedded: m("Sits inside the page where you place it, for example in the footer."),
  stock: m("On your product page, shown only while the product is sold out. Pair it with a “back in stock” flow."),
};

/** The title also opens the dialog it stands in. It is drawn before the fields, so an `autoFocus` field further on finds the dialog open and can take the focus. */
function DialogTitle({ children }: { children: string }) {
  const title = useRef<HTMLHeadingElement>(null);
  const focused = useRef<Element | null>(null);
  // The browser's own modal dialog: it keeps the focus inside and gives it back. In a layout effect, because it can only give it back while it is still on the page.
  useLayoutEffect(() => {
    const el = title.current?.closest("dialog");
    el?.showModal();
    // In development React runs this twice: the field that had the focus gets it again.
    if (focused.current instanceof HTMLElement) focused.current.focus();
    return () => {
      focused.current = document.activeElement;
      el?.close();
    };
  }, []);
  return <h2 ref={title} className="font-display text-xl font-semibold">{children}</h2>;
}

type DialogProps = {
  label: string;
  title: string;
  onClose: () => void;
  wide?: boolean;
  /** For the few that are neither. */
  width?: "max-w-md" | "max-w-3xl" | "max-w-2xl" | "max-w-lg";
  /** Whether closing would lose something. Left out, the dialog looks at the fields of the forms in it. */
  unsaved?: boolean;
  /** Changes with each save that leaves the dialog open: what is in the fields is safe then. */
  saved?: unknown;
  children: React.ReactNode;
};

/** A click beside it or Escape asks before typed text is lost. Its own buttons call `onClose` and close at once. */
export function Dialog({ label, title, onClose, wide, width = wide ? "max-w-2xl" : "max-w-lg", unsaved, saved, children }: DialogProps) {
  const t = useT();
  const ask = useConfirm();
  const box = useRef<HTMLDialogElement>(null);
  const [fields] = useState(watchFields);
  const pressedBeside = useRef(false);
  const stay = useRef(false);
  useLayoutEffect(() => {
    fields.start(box.current!.querySelectorAll<Field>("input, textarea, select"));
  }, [fields, saved]);
  const loses = () => unsaved ?? fields.changed();
  const leave = async () => {
    if (!loses() || (await ask(t("Close without saving? What you changed here will be lost."), t("Close without saving")))) onClose();
  };
  return (
    <dialog
      ref={box}
      // Written out for the email builder, which looks for it before it answers a key.
      role="dialog"
      aria-label={label}
      onCancel={(e) => {
        // Leaving the file chooser of a field in here is a "cancel" too, and not one for the dialog.
        if (e.target !== e.currentTarget) return;
        // Pressed again with nothing done in between, Escape closes it whatever we say here. Then it is opened again to ask.
        if (!e.cancelable && loses()) return void (stay.current = true);
        e.preventDefault();
        void leave();
      }}
      onClose={(e) => {
        if (!stay.current) return;
        stay.current = false;
        e.currentTarget.showModal();
        void leave();
      }}
      onFocus={(e) => "value" in e.target && fields.seen(e.target as unknown as Field)}
      onInput={(e) => fields.typed(e.target as Field)}
      // Selecting text and letting go beside the box is not a click beside it.
      onMouseDown={(e) => (pressedBeside.current = e.target === e.currentTarget)}
      onClick={(e) => pressedBeside.current && e.target === e.currentTarget && void leave()}
      className="fade-in h-full max-h-none w-full max-w-none place-items-center overflow-y-auto bg-transparent p-4 text-ink backdrop:bg-ink/40 open:grid"
    >
      <div onClick={(e) => e.stopPropagation()} className={`w-full ${width} pop-in space-y-4 rounded-2xl bg-surface p-6 shadow-xl`}>
        <div className="flex items-center justify-between">
          <DialogTitle>{title}</DialogTitle>
          <button type="button" aria-label={t("Close")} onClick={onClose} className="grid h-8 w-8 place-items-center rounded-lg hover:bg-mist">
            <X size={16} />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

/** A design in small: its colours, its words and what it does. */
function DesignTile({ d, checked, onChoose }: { d: FormDesign; checked: boolean; onChoose: () => void }) {
  const t = useT();
  const { background, ink, accent, wheel, quiz } = d.content;
  return (
    <label className="relative block cursor-pointer text-[13px]">
      <input type="radio" name="design" value={d.id} checked={checked} onChange={onChoose} className="peer sr-only" />
      <span aria-hidden className="relative mb-2 block h-32 overflow-hidden rounded-xl bg-mist ring-1 ring-line transition-shadow peer-checked:ring-2 peer-checked:ring-blue peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-blue">
        <span
          className={`absolute flex flex-col items-center justify-center gap-2 px-3 text-center shadow-sm ${d.kind === "bar" ? "inset-x-0 bottom-0 h-11 flex-row justify-between" : d.kind === "slide_in" ? "bottom-2 right-2 h-[88px] w-[68%] rounded-lg" : d.kind === "embedded" ? "inset-x-0 bottom-0 h-[84px]" : "inset-x-4 inset-y-3 rounded-lg"}`}
          style={{ background, color: ink }}
        >
          {wheel?.game === "wheel" && <span className="h-7 w-7 shrink-0 rounded-full" style={{ background: `conic-gradient(${accent} 0 25%, ${ink}33 0 50%, ${accent} 0 75%, ${ink}33 0)` }} />}
          {wheel?.game === "scratch" && <span className="h-5 w-16 shrink-0 rounded" style={{ background: `linear-gradient(100deg, ${accent} 45%, #c3c9d4 45%)` }} />}
          {wheel?.game === "gift" && <span className="flex shrink-0 gap-1.5">{[0, 1, 2].map((i) => <span key={i} className="h-5 w-5 rounded-sm" style={{ background: `linear-gradient(90deg, ${accent} 40%, ${ink} 40% 60%, ${accent} 60%)` }} />)}</span>}
          <span className="line-clamp-2 font-display text-[12.5px] font-semibold leading-tight">{t(d.content.heading)}</span>
          {quiz ? (
            <span className="flex gap-1">{[0, 1].map((i) => <span key={i} className="h-3.5 w-10 rounded-sm border" style={{ borderColor: accent }} />)}</span>
          ) : (
            <span className="h-3.5 w-14 shrink-0 rounded-sm" style={{ background: accent }} />
          )}
        </span>
      </span>
      <span className="font-medium">{t(d.name)}</span>
      <span className="block text-xs text-muted">{t(d.about)}</span>
    </label>
  );
}

export function NewFormButton() {
  const t = useT();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [design, setDesign] = useState("");
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <button onClick={() => (setDesign(""), setError(null), setOpen(true))} className={primary}>
        <Plus size={15} /> {t("New form")}
      </button>
      {open && (
        <Dialog wide label={t("New form")} title={t("New form")} onClose={() => setOpen(false)}>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              start(async () => {
                const r = await createFormAction(String(data.get("name") ?? ""), String(data.get("kind") ?? ""), design);
                if ("error" in r) setError(r.error);
                else router.push(`/forms/${r.id}`);
              });
            }}
          >
            <label className="block">
              <span className="mb-1 block text-[13px] font-medium">{t("Name")}</span>
              <input name="name" autoFocus placeholder={t("Welcome popup")} className={field} />
              <span className="mt-1 block text-xs text-muted">{t("Only you see this name.")}</span>
            </label>
            <fieldset>
              <legend className="mb-2 text-[13px] font-medium">{t("Start from")}</legend>
              <div className="grid max-h-[46vh] grid-cols-2 gap-x-3 gap-y-4 overflow-y-auto p-1 sm:grid-cols-3">
                <label className="relative block cursor-pointer text-[13px]">
                  <input type="radio" name="design" value="" checked={!design} onChange={() => setDesign("")} className="peer sr-only" />
                  <span aria-hidden className="mb-2 grid h-32 place-items-center rounded-xl border border-dashed border-line text-muted peer-checked:border-transparent peer-checked:ring-2 peer-checked:ring-blue peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-blue">
                    <Plus size={20} />
                  </span>
                  <span className="font-medium">{t("An empty form")}</span>
                  <span className="block text-xs text-muted">{t("Choose its kind below and write your own words.")}</span>
                </label>
                {FORM_DESIGNS.map((d) => (
                  <DesignTile key={d.id} d={d} checked={design === d.id} onChoose={() => setDesign(d.id)} />
                ))}
              </div>
            </fieldset>
            {!design && (
            <fieldset className="space-y-2">
              <legend className="mb-1 text-[13px] font-medium">{t("Kind")}</legend>
              {Object.keys(KIND_LABEL).map((k, i) => (
                <label key={k} className="flex items-start gap-2 text-[13px]">
                  <input type="radio" name="kind" value={k} defaultChecked={i === 0} className="mt-0.5 accent-blue" />
                  <span>
                    <span className="font-medium">{t(KIND_LABEL[k])}</span>
                    <span className="block text-xs text-muted">{t(KIND_HELP[k])}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            )}
            {error && <p role="alert" className="text-[13px] text-stamp">{error}</p>}
            <div className="flex gap-2">
              <button disabled={pending} className={primary}>{pending ? t("Creating") : t("Create and edit")}</button>
              <button type="button" onClick={() => setOpen(false)} className={quiet}>{t("Cancel")}</button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  );
}

export function CopyBox({ label, text }: { label: string; text: string }) {
  const t = useT();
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
          <Copy size={14} /> {copied ? t("Copied") : t("Copy")}
        </button>
      </div>
    </div>
  );
}

function Sites({ sites }: { sites: string[] }) {
  const t = useT();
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
      <p className="font-semibold">{t("Your site's address")}</p>
      <p className="mt-1 text-muted">{t("Inboxmill records activity only from the sites you name here. Links in your emails tell only these sites who clicked.")}</p>
      {sites.length > 0 && (
        <ul className="mt-3 space-y-1.5">
          {sites.map((h) => (
            <li key={h} className="flex items-center justify-between gap-3 rounded-lg bg-surface px-3 py-1.5">
              <span className="truncate font-medium">{h}</span>
              <button type="button" disabled={busy} onClick={() => run(() => removeSiteAction(h))} className="text-muted hover:text-stamp" aria-label={t("Remove {site}", { site: h })}>
                {t("Remove")}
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
        <input aria-label={t("Site address")} value={address} onChange={(e) => setAddress(e.target.value)} placeholder={t("example.com")} className={field} />
        <button type="submit" disabled={busy || !address.trim()} className={`${quiet} shrink-0 bg-surface`}>
          {t("Add site")}
        </button>
      </form>
      {error && <p className="mt-2 text-stamp">{error}</p>}
      {!sites.length && !error && <p className="mt-2 text-muted">{t("Until you add a site, forms still show but no activity is recorded.")}</p>}
    </div>
  );
}

export function InstallButton({ appUrl, seen, sites, label }: { appUrl: string; seen: { hosts: string[]; last: string | null }; sites: string[]; label?: string }) {
  const t = useT();
  const f = useFormat();
  const [open, setOpen] = useState(false);
  const tag = `<script async src="${appUrl}/s.js"></script>`;
  return (
    <>
      <button onClick={() => setOpen(true)} className={quiet}>
        <Code2 size={15} /> {label ?? t("Add to your site")}
      </button>
      {open && (
        <Dialog label={t("Add to your site")} title={t("Add Inboxmill to your site")} onClose={() => setOpen(false)} wide>
          <p className="text-[13px] text-muted">{t("Paste this once into every page of your site, just before the closing body tag. It shows your live forms and records what visitors look at.")}</p>
          <CopyBox label={t("The script")} text={tag} />
          <Sites sites={sites} />
          <div className="rounded-xl bg-mist p-4 text-[13px]">
            <p className="font-semibold">{t("Cookies and consent")}</p>
            <p className="mt-1 text-muted">
              {t("Forms show straight away. Recording what a visitor looks at uses a cookie, so it starts only after your cookie banner tells Inboxmill the visitor agreed:")}
            </p>
            <div className="mt-3">
              <CopyBox label={t("Call this when the visitor agrees")} text={`window.inboxmill = window.inboxmill || [];\nwindow.inboxmill.push(["consent", true]);`} />
            </div>
            <p className="mt-3 text-muted">{t("If your site needs no consent for this, use this tag instead and recording starts at once:")}</p>
            <div className="mt-2">
              <CopyBox label={t("Script without waiting for consent")} text={`<script async src="${appUrl}/s.js" data-consent="granted"></script>`} />
            </div>
          </div>
          <p className="text-[13px]">
            {seen.hosts.length ? (
              <>
                {seen.last
                  ? t.rich("<b>Recording works.</b> Seen on {hosts}, last activity {when}.", {
                      hosts: seen.hosts.join(", "),
                      when: f.dateTime(seen.last, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }),
                      b: (c) => <span className="font-semibold text-leaf">{c}</span>,
                    })
                  : t.rich("<b>Recording works.</b> Seen on {hosts}.", { hosts: seen.hosts.join(", "), b: (c) => <span className="font-semibold text-leaf">{c}</span> })}
              </>
            ) : (
              <span className="text-muted">{t("No activity has arrived from your sites yet. It shows here once a visitor has agreed to cookies.")}</span>
            )}
          </p>
        </Dialog>
      )}
    </>
  );
}
