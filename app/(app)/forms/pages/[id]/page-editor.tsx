"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ExternalLink, Redo2, Undo2 } from "lucide-react";
import { Badge, type Tone } from "@/components/ui";
import { useT } from "@/components/i18n";
import { SEND_ONLY, useCan } from "@/components/role";
import { m } from "@/lib/i18n/translate";
import type { Block } from "@/lib/email/blocks";
import { resolveTheme, type Brand, type ThemePatch } from "@/lib/email/theme";
import { everyBlock, findBlock, replaceBlock } from "@/lib/email/tree";
import { blocksSaving } from "@/app/(app)/campaigns/[id]/edit/blank";
import { BuilderProvider } from "@/app/(app)/campaigns/[id]/edit/builder";
import { SidePanel } from "@/app/(app)/campaigns/[id]/edit/side-panel";
import { Canvas } from "@/app/(app)/campaigns/[id]/edit/canvas";
import { Inspector, ThemeFields } from "@/app/(app)/campaigns/[id]/edit/inspector";
import { PageContext, type PageForms } from "@/app/(app)/campaigns/[id]/edit/page-context";
import { Dialog, field, primary, quiet } from "../../forms-client";
import { deletePageAction, previewPageAction, savePageAction, setPageStatusAction } from "../actions";

type Page = { id: string; name: string; slug: string; title: string; description: string; status: "draft" | "live" | "paused"; blocks: Block[]; styles: ThemePatch | null };
type Content = Pick<Page, "blocks" | "styles">;
const STATUS: Record<Page["status"], [string, Tone]> = { draft: [m("Draft"), "grey"], live: [m("Live"), "leaf"], paused: [m("Paused"), "wheat"] };
const label = "mb-1 block text-[13px] font-medium";
const hint = "mt-1 block text-xs text-muted";
const icon = "grid h-8 w-8 place-items-center rounded-lg border border-line bg-surface hover:bg-mist disabled:opacity-40";

export function PageEditor({ page, forms, brand, base, shop }: { shop: boolean; page: Page; forms: PageForms; brand: Brand; base: string }) {
  const t = useT();
  const router = useRouter();
  const canSend = useCan("send");
  const [p, setP] = useState(page);
  const [saved, setSaved] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [view, setView] = useState<"design" | "preview">("design");
  const [deleting, setDeleting] = useState(false);
  const [pending, start] = useTransition();
  const set = (patch: Partial<Page>) => {
    setP((x) => ({ ...x, ...patch }));
    setSaved(false);
  };

  // Undo and redo, as in the email editor: what is typed in one go is one step.
  const past = useRef<Content[]>([]);
  const future = useRef<Content[]>([]);
  const last = useRef(0);
  const now: Content = { blocks: p.blocks, styles: p.styles };
  const change = (c: Partial<Content>) => {
    if (Date.now() - last.current > 700 || (c.blocks && everyBlock(c.blocks).length !== everyBlock(p.blocks).length)) past.current = [...past.current.slice(-99), now];
    last.current = Date.now();
    future.current = [];
    set(c);
  };
  const step = (from: React.RefObject<Content[]>, to: React.RefObject<Content[]>) => {
    const c = from.current.pop();
    if (!c) return;
    to.current.push(now);
    last.current = 0;
    set(c);
  };

  useEffect(() => {
    if (saved) return;
    const stay = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", stay);
    return () => window.removeEventListener("beforeunload", stay);
  }, [saved]);

  const save = async (): Promise<boolean> => {
    const bad = p.blocks.map(blocksSaving).find(Boolean);
    if (bad) return setError(t(bad)), false;
    const r = await savePageAction(p.id, { name: p.name, slug: p.slug, title: p.title, description: p.description, blocks: p.blocks, styles: p.styles });
    if ("error" in r) return setError(r.error), false;
    setError(null);
    setSaved(true);
    return true;
  };
  const turn = (status: "live" | "paused") =>
    start(async () => {
      if (!saved && !(await save())) return;
      const r = await setPageStatusAction(p.id, status);
      if ("error" in r) return setError(r.error);
      setError(null);
      setP((x) => ({ ...x, status }));
      router.refresh();
    });

  const theme = resolveTheme(brand.theme, p.styles);
  const chosen = selected ? (findBlock(p.blocks, selected)?.block ?? null) : null;
  const asleep = forms.filter((f) => f.status !== "live" && everyBlock(p.blocks).some((b) => b.type === "form" && b.form === f.id));
  const address = `${base}/p/${p.slug}`;
  const locked = p.status === "live" && !canSend;

  return (
    <PageContext.Provider value={forms}>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <h1 className="font-display text-[26px] font-semibold leading-tight tracking-tight">{p.name || t("Landing page")}</h1>
          <Badge tone={STATUS[p.status][1]}>{t(STATUS[p.status][0])}</Badge>
          {p.status === "live" && (
            <a href={address} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[13px] font-medium text-blue hover:underline">
              {t("Open the page")} <ExternalLink size={13} />
            </a>
          )}
        </div>
        <div className="flex items-center gap-2">
          <span role="status" className="text-xs text-muted">{saved ? t("Saved") : t("Not saved yet")}</span>
          <button disabled={pending || saved || locked} onClick={() => start(async () => void (await save()))} className={quiet}>{t("Save")}</button>
          {p.status === "live" ? (
            <button disabled={pending || !canSend} title={canSend ? undefined : t(SEND_ONLY)} onClick={() => turn("paused")} className={quiet}>{t("Pause")}</button>
          ) : (
            <button disabled={pending || !canSend} title={canSend ? undefined : t(SEND_ONLY)} onClick={() => turn("live")} className={primary}>{t("Put live")}</button>
          )}
        </div>
      </div>
      {error && <p role="alert" className="mb-4 rounded-xl border border-stamp/30 bg-stamp-soft px-4 py-3 text-[13px] text-stamp">{error}</p>}
      {p.status !== "live" && asleep.length > 0 && (
        <p className="mb-4 rounded-xl bg-mist px-4 py-3 text-[13px]">
          {t("Before the page can go live, put its form live:")}{" "}
          {asleep.map((f) => <Link key={f.id} href={`/forms/${f.id}`} className="mr-2 font-semibold text-blue hover:underline">{f.name}</Link>)}
        </p>
      )}

      <BuilderProvider shop={shop} blocks={p.blocks} theme={theme} brand={brand} selected={selected} onSelect={setSelected} onChange={(blocks) => change({ blocks })}>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_300px]">
        <section aria-label={t("Content")} className="min-w-0 space-y-3">
          <div className="flex items-center justify-end gap-1.5">
            <button aria-label={t("Undo")} title={t("Undo")} disabled={!past.current.length} onClick={() => step(past, future)} className={icon}><Undo2 size={15} /></button>
            <button aria-label={t("Redo")} title={t("Redo")} disabled={!future.current.length} onClick={() => step(future, past)} className={icon}><Redo2 size={15} /></button>
            <button aria-pressed={view === "preview"} onClick={() => setView(view === "preview" ? "design" : "preview")} className="inline-flex h-8 items-center rounded-lg border border-line bg-surface px-2.5 text-[13px] font-medium hover:bg-mist">
              {view === "preview" ? t("Back to editing") : t("Preview")}
            </button>
          </div>
          {view === "preview" ? (
            <PagePreview page={p} />
          ) : (
            <Canvas />
          )}
        </section>

        <aside className="self-start lg:sticky lg:top-20">
          {view === "design" && (
            <SidePanel
              block={chosen && (
                <Inspector key={chosen.id} b={chosen} theme={theme} onChange={(b) => change({ blocks: replaceBlock(p.blocks, b) })} trackBlock={() => {}} savedFilters={[]} />
              )}
              look={
                <>
                  <h2 className="mb-1 font-display text-base font-semibold">{t("The look of the page")}</h2>
                  <p className="mb-3 text-xs text-muted">{t("Colours and letters for the whole page.")}</p>
                  <ThemeFields value={p.styles ?? {}} base={resolveTheme(brand.theme)} onChange={(styles) => change({ styles: Object.keys(styles).length ? styles : null })} />
                </>
              }
              about={
                <section aria-label={t("The page")}>
            <div className="space-y-4">
              <label className="block">
                <span className={label}>{t("Name")}</span>
                <input value={p.name} maxLength={120} onChange={(e) => set({ name: e.target.value })} className={field} />
                <span className={hint}>{t("Only you see this name.")}</span>
              </label>
              <label className="block">
                <span className={label}>{t("Address")}</span>
                <input value={p.slug} maxLength={60} onChange={(e) => set({ slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-") })} className={field} />
                <span className={`${hint} break-all`}>{address}</span>
                {page.status === "live" && p.slug !== page.slug && <span className="mt-1 block text-xs text-stamp">{t("Links to the old address stop working once you save.")}</span>}
              </label>
              <label className="block">
                <span className={label}>{t("Title")}</span>
                <input value={p.title} maxLength={120} placeholder={p.name} onChange={(e) => set({ title: e.target.value })} className={field} />
                <span className={hint}>{t("In the browser's tab, in search results and when someone shares the page.")}</span>
              </label>
              <label className="block">
                <span className={label}>{t("Description")}</span>
                <textarea value={p.description} maxLength={300} rows={3} onChange={(e) => set({ description: e.target.value })} className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px]" />
                <span className={hint}>{t("One or two sentences under the title there.")}</span>
              </label>
            </div>
          <button disabled={locked} onClick={() => setDeleting(true)} className="mt-5 text-[13px] font-semibold text-stamp hover:underline disabled:opacity-40">{t("Delete this page")}</button>
                </section>
              }
            />
          )}
        </aside>
      </div>
      </BuilderProvider>

      {deleting && (
        <Dialog label={t("Delete page")} title={t("Delete {name}?", { name: p.name })} onClose={() => setDeleting(false)}>
          <p className="text-[13px] text-muted">{t("Its address stops working at once. The form stays, and so does everyone who signed up. This cannot be undone.")}</p>
          <div className="flex gap-2">
            <button
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const r = await deletePageAction(p.id);
                  if ("error" in r) return setError(r.error);
                  router.push("/forms");
                })
              }
              className="inline-flex h-9 items-center rounded-lg bg-stamp px-3.5 text-[13px] font-semibold text-white disabled:opacity-50"
            >
              {t("Delete")}
            </button>
            <button type="button" onClick={() => setDeleting(false)} className={quiet}>{t("Cancel")}</button>
          </div>
        </Dialog>
      )}
    </PageContext.Provider>
  );
}

function PagePreview({ page }: { page: Page }) {
  const t = useT();
  const [doc, setDoc] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [phone, setPhone] = useState(false);
  const key = JSON.stringify({ title: page.title || page.name, description: page.description, blocks: page.blocks, styles: page.styles });
  useEffect(() => {
    let stale = false;
    void previewPageAction(JSON.parse(key)).then((r) => {
      if (stale) return;
      setError("error" in r ? r.error : null);
      if ("html" in r) setDoc(r.html);
    });
    return () => void (stale = true);
  }, [key]);
  return (
    <div>
      <div className="mb-3 inline-flex rounded-lg bg-mist p-0.5" role="radiogroup" aria-label={t("Preview size")}>
        {[false, true].map((x) => (
          <button key={String(x)} role="radio" aria-checked={phone === x} onClick={() => setPhone(x)} className={`rounded-md px-2.5 py-1 text-xs font-semibold ${phone === x ? "bg-surface shadow-sm" : "text-muted"}`}>
            {x ? t("Phone##device") : t("Desktop")}
          </button>
        ))}
      </div>
      {error ? <p role="alert" className="text-[13px] text-stamp">{error}</p> : <iframe title={t("Page preview")} srcDoc={doc} sandbox="allow-scripts" className="mx-auto block h-[720px] w-full rounded-xl border border-line bg-white" style={{ maxWidth: phone ? 375 : undefined }} />}
      <p className="mt-2 text-xs text-muted">{t("This is the real form. Try it: nothing is sent from the preview.")}</p>
    </div>
  );
}
