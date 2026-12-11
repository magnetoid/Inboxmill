"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, ArrowLeft, ArrowRight, Braces, Check, ChevronRight, LayoutTemplate, Redo2, Undo2 } from "lucide-react";
import type { Block } from "@/lib/email/blocks";
import type { Filter } from "@/lib/contacts/filter-types";
import { emptyFilter } from "@/lib/contacts/filter-types";
import { FilterBuilder } from "@/components/filter-builder";
import { previewCount } from "@/app/(app)/audience/actions";
import { saveDraftAction, sendInfoAction, sendTestAction, startCampaignAction, type DraftPatch } from "../../actions";
import { resolveTheme, type Brand, type ThemePatch } from "@/lib/email/theme";
import { copyBlock, findBlock, replaceBlock } from "@/lib/email/tree";
import { missing, newId } from "./blank";
import { Canvas } from "./canvas";
import { Inspector, ThemeFields } from "./inspector";
import { Preview } from "./preview";
import { TemplatesDialog } from "./templates-dialog";

type Draft = { id: string; name: string; subject: string; previewText: string; mode: "blocks" | "html"; blocks: Block[]; html: string; styles: ThemePatch | null; filter: Filter | null };
type Saved = { id: string; name: string; filter: Filter; count: number };

const input = "h-9 w-full rounded-lg border border-line bg-surface px-3 text-[13px]";
const area = "w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px] leading-relaxed";
type Content = { blocks: Block[]; styles: ThemePatch | null };
type Step = 1 | 2 | 3;
const STEP_OF: Record<string, Step> = { setup: 1, design: 2, review: 3 };

/** Which blocks there are, and in what order. */
const shape = (blocks: Block[]): string => JSON.stringify(blocks.map((b) => (b.type === "columns" ? [b.id, b.columns.map((x) => x.map((y) => y.id))] : b.id)));

export function Editor({ campaign, savedFilters, fields, brand, flow = null, initialStep }: { campaign: Draft; savedFilters: Saved[]; fields: string[]; brand: Brand; flow?: { id: string; name: string } | null; initialStep?: string }) {
  const [d, setD] = useState<Draft>(campaign);
  const [step, setStep] = useState<Step>(STEP_OF[initialStep ?? ""] ?? 1);
  const [status, setStatus] = useState<"saved" | "saving" | "dirty" | { error: string }>("saved");
  const [test, setTest] = useState<{ ok: string } | { error: string } | null>(null);
  const [testing, startTest] = useTransition();
  const [selected, setSelected] = useState<string | null>(null);
  const [view, setView] = useState<"design" | "preview">("design");
  const [templates, setTemplates] = useState(false);
  /** Puts a personal field where the owner last wrote. */
  const insert = useRef<((tag: string) => void) | null>(null);
  const first = useRef(true);
  const unsaved = useRef<Draft | null>(null);

  const initialAudience = (): string => {
    if (!campaign.filter) return "all";
    const k = JSON.stringify(campaign.filter);
    return savedFilters.find((s) => JSON.stringify(s.filter) === k)?.id ?? "custom";
  };
  const [audience, setAudience] = useState(initialAudience);

  // Autosave one second after the last change.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    setStatus("dirty");
    unsaved.current = d;
    const t = setTimeout(async () => {
      unsaved.current = null;
      setStatus("saving");
      const bad = d.blocks.map(missing).find(Boolean);
      const ok = !bad;
      const patch: DraftPatch = { name: d.name, subject: d.subject, previewText: d.previewText, mode: d.mode, html: d.html, styles: d.styles, filter: d.filter, ...(ok ? { blocks: d.blocks } : {}) };
      const r = await saveDraftAction(d.id, patch).catch(() => ({ error: "Not saved. Check your connection, then change something to try again." }));
      if ("error" in r) setStatus({ error: r.error });
      else setStatus(ok ? "saved" : { error: `Blocks not saved. ${bad}` });
    }, 1000);
    return () => clearTimeout(t);
  }, [d]);

  // Leaving within that second must not lose it.
  useEffect(
    () => () => {
      const x = unsaved.current;
      if (x) void saveDraftAction(x.id, { name: x.name, subject: x.subject, previewText: x.previewText, mode: x.mode, html: x.html, styles: x.styles, filter: x.filter, ...(x.blocks.some(missing) ? {} : { blocks: x.blocks }) }).catch(() => {});
    },
    [],
  );

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));

  // Undo and redo. Changes close together, like typing a word, are one step. Adding, moving or deleting a block is always its own.
  const past = useRef<Content[]>([]);
  const future = useRef<Content[]>([]);
  const lastChange = useRef(0);
  /** What is in the email this moment, also for something that was set up a while ago. */
  const latest = useRef<Content>(campaign);
  latest.current = { blocks: d.blocks, styles: d.styles };
  const put = (c: Content) => {
    latest.current = c;
    setD((x) => ({ ...x, ...c }));
  };
  const change = (c: Partial<Content>) => {
    const now = latest.current;
    const moved = !!c.blocks && shape(c.blocks) !== shape(now.blocks);
    if (moved || Date.now() - lastChange.current > 700) past.current = [...past.current.slice(-99), now];
    lastChange.current = moved ? 0 : Date.now();
    future.current = [];
    put({ ...now, ...c });
  };
  const undo = () => {
    const c = past.current.pop();
    if (!c) return;
    future.current.push(latest.current);
    lastChange.current = 0;
    put(c);
  };
  const redo = () => {
    const c = future.current.pop();
    if (!c) return;
    past.current.push(latest.current);
    lastChange.current = 0;
    put(c);
  };
  const keys = useRef({ undo, redo });
  keys.current = { undo, redo };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      // In a text box, the browser's own undo is the right one.
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z" || el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return;
      e.preventDefault();
      if (e.shiftKey) keys.current.redo();
      else keys.current.undo();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const theme = resolveTheme(brand.theme, d.styles);
  const chosen = selected ? (findBlock(d.blocks, selected)?.block ?? null) : null;
  const trackInsert = (fn: (tag: string) => void) => {
    insert.current = fn;
  };
  /** The same for a block's own box. It is looked up again when the field is put in: it may have changed, or be gone. */
  const trackBlock = (id: string, add: (b: Block, tag: string) => Block) =>
    trackInsert((tag) => {
      const hit = findBlock(latest.current.blocks, id);
      if (hit) change({ blocks: replaceBlock(latest.current.blocks, add(hit.block, tag)) });
    });
  const track = (set: (v: string) => void) => ({
    onFocus: (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const el = e.currentTarget;
      insert.current = (tag) => {
        const at = el.selectionStart ?? el.value.length;
        set(el.value.slice(0, at) + tag + el.value.slice(el.selectionEnd ?? at));
        requestAnimationFrame(() => {
          el.focus();
          el.setSelectionRange(at + tag.length, at + tag.length);
        });
      };
    },
  });
  const insertTag = (tag: string) => insert.current?.(tag);

  const chooseAudience = (v: string) => {
    setAudience(v);
    if (v === "all") set("filter", null);
    else if (v === "custom") set("filter", d.filter ?? emptyFilter());
    else set("filter", savedFilters.find((s) => s.id === v)!.filter);
  };

  const saveLabel = typeof status === "object" ? status.error : status === "saved" ? "Saved" : "Saving";
  const steps = [
    { n: 1, key: "setup", label: "Setup" },
    { n: 2, key: "design", label: "Design" },
    { n: 3, key: "review", label: flow ? "Review" : "Review and send" },
  ] as const;
  const go = (n: Step) => {
    setStep(n);
    setSelected(null);
    setView("design");
    window.history.replaceState(null, "", `?step=${steps[n - 1].key}`);
    window.scrollTo({ top: 0 });
  };
  const save = async () => {
    const bad = d.blocks.map(missing).find(Boolean);
    if (bad) return bad;
    const r = await saveDraftAction(d.id, { name: d.name, subject: d.subject, previewText: d.previewText, mode: d.mode, blocks: d.blocks, html: d.html, styles: d.styles, filter: d.filter });
    return "error" in r ? r.error : null;
  };
  const audienceName = !d.filter ? "Everyone subscribed" : audience === "custom" ? "A custom filter" : (savedFilters.find((x) => x.id === audience)?.name ?? "A filter");
  const contentProblem = d.mode === "html" ? (d.html.trim() ? null : "The email has no content yet.") : !d.blocks.length ? "The email has no blocks yet." : (d.blocks.map(missing).find(Boolean) ?? null);

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <Link href={flow ? `/flows/${flow.id}` : "/campaigns"} aria-label={flow ? "Back to the flow" : "Back to campaigns"} className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-muted hover:bg-surface hover:text-ink">
            <ArrowLeft size={17} />
          </Link>
          <input
            aria-label="Campaign name"
            value={d.name}
            onChange={(e) => set("name", e.target.value)}
            className="min-w-0 rounded-lg bg-transparent px-2 py-1 font-display text-[24px] font-semibold tracking-tight hover:bg-surface focus:bg-surface"
          />
          <span role="status" className={`shrink-0 text-xs ${typeof status === "object" ? "text-stamp" : "text-muted"}`}>
            {saveLabel}
          </span>
        </div>
      </div>

      <nav aria-label="Steps" className="mb-6">
        <ol className="flex flex-wrap items-center gap-2">
          {steps.map((x, i) => (
            <li key={x.key} className="flex items-center gap-2">
              {i > 0 && <ChevronRight size={15} className="text-muted" aria-hidden />}
              <button
                type="button"
                onClick={() => go(x.n)}
                aria-label={`${x.n} ${x.label}`}
                aria-current={step === x.n ? "step" : undefined}
                className={`inline-flex h-9 items-center gap-2 rounded-full border px-3.5 text-[13px] font-semibold ${step === x.n ? "border-blue bg-blue text-white" : step > x.n ? "border-line bg-surface text-ink hover:bg-mist" : "border-line bg-surface text-muted hover:bg-mist"}`}
              >
                <span className={`grid h-5 w-5 place-items-center rounded-full text-[11px] ${step === x.n ? "bg-white/20" : step > x.n ? "bg-leaf-soft text-leaf" : "bg-mist"}`}>{step > x.n ? <Check size={12} /> : x.n}</span>
                {x.label}
              </button>
            </li>
          ))}
        </ol>
      </nav>

      {step === 1 && (
        <section aria-label="Setup" className="mx-auto max-w-2xl space-y-5 rounded-2xl border border-line bg-surface p-6">
          <div>
            <h2 className="font-display text-lg font-semibold">Who gets it, and what they see in their inbox</h2>
            <p className="text-[13px] text-muted">You can come back and change this at any time before it is sent.</p>
          </div>
          <label className="block">
            <span className="mb-1 block text-[13px] font-medium">Subject</span>
            <input value={d.subject} onChange={(e) => set("subject", e.target.value)} {...track((v) => set("subject", v))} className={input} placeholder="New teas for {{first_name|there}}" />
          </label>
          <label className="block">
            <span className="mb-1 block text-[13px] font-medium">Preview text</span>
            <input value={d.previewText} onChange={(e) => set("previewText", e.target.value)} {...track((v) => set("previewText", v))} className={input} />
            <span className="mt-1 block text-xs text-muted">Shown after the subject in most inboxes.</span>
          </label>
          <div className="flex justify-end">
            <FieldMenu fields={fields} onPick={insertTag} />
          </div>
          {flow ? (
            <p className="rounded-xl bg-mist px-3 py-2.5 text-[13px] text-muted">
              This email belongs to the flow <span className="font-medium text-ink">{flow.name}</span>. It goes to each person when they reach its step, so it has no audience of its own.
            </p>
          ) : (
            <div>
              <label className="block">
                <span className="mb-1 block text-[13px] font-medium">Send to</span>
                <select value={audience} onChange={(e) => chooseAudience(e.target.value)} className={input}>
                  <option value="all">Everyone subscribed</option>
                  {savedFilters.length > 0 && (
                    <optgroup label="Saved filters">
                      {savedFilters.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  <option value="custom">Custom filter</option>
                </select>
              </label>
              {audience === "custom" && (
                <div className="mt-3">
                  <FilterBuilder value={d.filter ?? emptyFilter()} onChange={(f) => set("filter", f)} fields={fields} />
                </div>
              )}
              <AudienceCount filter={d.filter} />
            </div>
          )}
          <div className="flex justify-end border-t border-line pt-4">
            <button type="button" onClick={() => go(2)} className={primaryButton}>
              Next: design <ArrowRight size={15} />
            </button>
          </div>
        </section>
      )}

      {step === 2 && (
        <>
          <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_280px]">
            <section aria-label="Content" className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex rounded-lg bg-mist p-0.5" role="radiogroup" aria-label="Content type">
                  {(["blocks", "html"] as const).map((m) => (
                    <button
                      key={m}
                      role="radio"
                      aria-checked={d.mode === m}
                      onClick={() => set("mode", m)}
                      className={`rounded-md px-2.5 py-1 text-xs font-semibold ${d.mode === m ? "bg-surface shadow-sm" : "text-muted"}`}
                    >
                      {m === "blocks" ? "Blocks" : "Paste HTML instead"}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {d.mode === "blocks" && (
                    <>
                      <button aria-label="Undo" title="Undo" disabled={!past.current.length} onClick={undo} className={iconButton}><Undo2 size={15} /></button>
                      <button aria-label="Redo" title="Redo" disabled={!future.current.length} onClick={redo} className={iconButton}><Redo2 size={15} /></button>
                      <button onClick={() => setTemplates(true)} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 text-[13px] font-medium hover:bg-mist"><LayoutTemplate size={14} /> Templates</button>
                    </>
                  )}
                  <FieldMenu fields={fields} onPick={insertTag} />
                  <button aria-pressed={view === "preview"} onClick={() => setView(view === "preview" ? "design" : "preview")} className="inline-flex h-8 items-center rounded-lg border border-line bg-surface px-2.5 text-[13px] font-medium hover:bg-mist">
                    {view === "preview" ? "Back to editing" : "Preview"}
                  </button>
                </div>
              </div>

              {view === "preview" ? (
                <Preview mode={d.mode} blocks={d.blocks} html={d.html} previewText={d.previewText} subject={d.subject} styles={d.styles} />
              ) : d.mode === "html" ? (
                <label className="block">
                  <span className="sr-only">HTML</span>
                  <textarea
                    value={d.html}
                    onChange={(e) => set("html", e.target.value)}
                    {...track((v) => set("html", v))}
                    rows={28}
                    spellCheck={false}
                    placeholder="<html>…</html>"
                    className={`${area} font-mono text-xs`}
                  />
                  <span className="mt-1 block text-xs text-muted">
                    Put <code>{"{{unsubscribe_url}}"}</code> where your unsubscribe link goes. Without it, a short unsubscribe line is added at the bottom.
                  </span>
                </label>
              ) : (
                <Canvas blocks={d.blocks} theme={theme} brand={brand} selected={selected} onSelect={setSelected} onChange={(blocks) => change({ blocks })} track={trackInsert} trackBlock={trackBlock} />
              )}
            </section>

            {d.mode === "blocks" && view === "design" && (
              <aside className="self-start rounded-2xl border border-line bg-surface p-5 lg:sticky lg:top-20">
                {chosen ? (
                  <Inspector key={chosen.id} b={chosen} theme={theme} onChange={(b) => change({ blocks: replaceBlock(d.blocks, b) })} trackBlock={trackBlock} />
                ) : (
                  <section aria-label="Look">
                    <h2 className="mb-3 font-display text-base font-semibold">Look of this email</h2>
                    <ThemeFields value={d.styles ?? {}} base={resolveTheme(brand.theme)} onChange={(v) => change({ styles: Object.keys(v).length ? v : null })} />
                    <p className="mt-3 text-xs text-muted">What you leave alone comes from your brand, in <Link href="/settings#brand" className="underline">Settings</Link>.</p>
                  </section>
                )}
              </aside>
            )}
          </div>
          <div className="mt-5 flex justify-between border-t border-line pt-4">
            <button type="button" onClick={() => go(1)} className={quietButton}>
              <ArrowLeft size={15} /> Back: setup
            </button>
            <button type="button" onClick={() => go(3)} className={primaryButton}>
              Next: {flow ? "review" : "review and send"} <ArrowRight size={15} />
            </button>
          </div>
        </>
      )}

      {step === 3 && (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
          <section aria-label="How it looks">
            <Preview mode={d.mode} blocks={d.blocks} html={d.html} previewText={d.previewText} subject={d.subject} styles={d.styles} />
          </section>
          <div className="space-y-5 self-start lg:sticky lg:top-20">
            <section aria-label="Check" className="rounded-2xl border border-line bg-surface p-5">
              <h2 className="mb-3 font-display text-base font-semibold">Check before it goes</h2>
              <ul className="space-y-3 text-[13px]">
                <CheckRow ok={!!d.subject.trim()} label="Subject" value={d.subject.trim() || "No subject yet"} onChange={() => go(1)} />
                <CheckRow ok label="Preview text" value={d.previewText.trim() || "None: inboxes show the start of the email"} onChange={() => go(1)} />
                {!flow && <CheckRow ok label="Send to" value={<>{audienceName}. <AudienceCount filter={d.filter} inline /></>} onChange={() => go(1)} />}
                <CheckRow ok={!contentProblem} label="Content" value={contentProblem ?? (d.mode === "html" ? "Your own HTML" : `${d.blocks.length} ${d.blocks.length === 1 ? "block" : "blocks"}`)} onChange={() => go(2)} />
              </ul>
              <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4">
                <button disabled={testing} onClick={() => startTest(async () => setTest(await sendTestAction(d.id)))} className={quietButton}>
                  {testing ? "Sending" : "Send a test"}
                </button>
                {test ? (
                  <span role="status" className={`text-[13px] ${"error" in test ? "text-stamp" : "text-leaf"}`}>{"error" in test ? test.error : test.ok}</span>
                ) : (
                  <span className="text-xs text-muted">Goes to your own address.</span>
                )}
              </div>
            </section>
            {flow ? (
              <section className="rounded-2xl border border-line bg-surface p-5 text-[13px]">
                <p className="text-muted">This email goes out from the flow <span className="font-medium text-ink">{flow.name}</span>, to each person when they reach its step.</p>
                <Link href={`/flows/${flow.id}`} className={`${primaryButton} mt-3`}>
                  Back to the flow
                </Link>
              </section>
            ) : (
              <SendPanel id={d.id} save={save} problem={!d.subject.trim() ? "Add a subject first." : contentProblem} />
            )}
            <button type="button" onClick={() => go(2)} className={quietButton}>
              <ArrowLeft size={15} /> Back: design
            </button>
          </div>
        </div>
      )}

      {templates && (
        <TemplatesDialog
          blocks={d.blocks}
          styles={d.styles}
          onClose={() => setTemplates(false)}
          onUse={(t) => {
            lastChange.current = 0;
            change({ blocks: t.blocks.map((b) => copyBlock(b, newId)), styles: t.styles });
            setSelected(null);
            setTemplates(false);
          }}
        />
      )}
    </div>
  );
}

function CheckRow({ ok, label, value, onChange }: { ok: boolean; label: string; value: React.ReactNode; onChange: () => void }) {
  return (
    <li className="flex items-start gap-2.5">
      <span className={`mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full ${ok ? "bg-leaf-soft text-leaf" : "bg-wheat-soft text-[#8a5d0c]"}`} aria-hidden>
        {ok ? <Check size={12} /> : <AlertTriangle size={12} />}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-xs text-muted">{label}</p>
        <p className={`break-words ${ok ? "" : "font-medium text-[#8a5d0c]"}`}>{value}</p>
      </div>
      <button type="button" onClick={onChange} className="shrink-0 text-xs font-medium text-blue hover:underline" aria-label={`Change ${label.toLowerCase()}`}>
        Change
      </button>
    </li>
  );
}

const primaryButton = "inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue px-3.5 text-[13px] font-semibold text-white hover:bg-[#1b39c4] disabled:opacity-50";
const quietButton = "inline-flex h-9 items-center gap-1.5 rounded-lg border border-line bg-surface px-3.5 text-[13px] font-semibold hover:bg-mist disabled:opacity-50";

const iconButton = "grid h-8 w-8 place-items-center rounded-lg border border-line bg-surface hover:bg-mist disabled:opacity-40";

const pad = (n: number) => String(n).padStart(2, "0");
const localInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

function SendPanel({ id, save, problem }: { id: string; save: () => Promise<string | null>; problem: string | null }) {
  const router = useRouter();
  const [info, setInfo] = useState<{ recipients: number; from: string | null } | null>(null);
  const [when, setWhen] = useState<"now" | "later">("now");
  const [at, setAt] = useState(() => localInput(new Date(Date.now() + 3600_000)));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  useEffect(() => {
    let stale = false;
    // Save first, so the count matches what is on screen.
    save().then(async (err) => {
      if (stale) return;
      if (err) setError(err);
      const i = await sendInfoAction(id);
      if (!stale) setInfo(i);
    });
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const n = info?.recipients ?? 0;
  const people = `${n.toLocaleString("en-IE")} ${n === 1 ? "person" : "people"}`;
  const blocked = !info ? null : !info.from ? "Connect a mail provider in Settings first." : n === 0 ? "Nobody matches. Choose who gets this campaign." : problem;

  return (
    <section aria-label="Send" className="space-y-4 rounded-2xl border border-line bg-surface p-5">
      <h2 className="font-display text-base font-semibold">Send</h2>
      {!info ? (
        <p className="text-[13px] text-muted">Counting recipients</p>
      ) : (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 rounded-xl bg-mist p-4 text-[13px]">
          <dt className="text-muted">To</dt>
          <dd className="num font-semibold">{people}</dd>
          <dt className="text-muted">From</dt>
          <dd className="truncate font-medium">{info.from ?? "No mail provider connected"}</dd>
        </dl>
      )}

      <fieldset className="space-y-2">
        <legend className="sr-only">When</legend>
        {(["now", "later"] as const).map((k) => (
          <label key={k} className="flex items-center gap-2 text-[13px] font-medium">
            <input type="radio" name="when" checked={when === k} onChange={() => setWhen(k)} className="accent-blue" />
            {k === "now" ? "Send now" : "Schedule"}
          </label>
        ))}
        {when === "later" && (
          <label className="block pl-6">
            <span className="sr-only">Date and time</span>
            <input type="datetime-local" value={at} min={localInput(new Date())} onChange={(e) => setAt(e.target.value)} className={input} />
            <span className="mt-1 block text-xs text-muted">Your time zone: {zone}. Anyone who subscribes before then is included.</span>
          </label>
        )}
      </fieldset>

      {(error ?? blocked) && <p role="alert" className="text-[13px] text-stamp">{error ?? blocked}</p>}

      <button
        disabled={pending || !info || !!blocked}
        onClick={() =>
          start(async () => {
            setError(null);
            const err = await save();
            if (err) return setError(err);
            const r = await startCampaignAction(id, when === "later" ? new Date(at).toISOString() : undefined);
            if ("error" in r) setError(r.error);
            else router.push(r.scheduled ? "/campaigns?status=scheduled" : `/campaigns/${id}`);
          })
        }
        className={`${primaryButton} w-full justify-center`}
      >
        {pending ? "Starting" : when === "later" ? `Schedule for ${people}` : `Send to ${people}`}
      </button>
    </section>
  );
}

function AudienceCount({ filter, inline }: { filter: Filter | null; inline?: boolean }) {
  const [n, setN] = useState<number | null>(null);
  const key = JSON.stringify(filter);
  useEffect(() => {
    let stale = false;
    previewCount(JSON.parse(key)).then((v) => !stale && setN(v), () => !stale && setN(null));
    return () => {
      stale = true;
    };
  }, [key]);
  const words = n === null ? "Counting" : <><span className="font-semibold text-ink">{n.toLocaleString("en-IE")}</span> {n === 1 ? "person" : "people"} will get this</>;
  if (inline) return <span className="num text-muted">{words}</span>;
  return <p className="num mt-2 text-[13px] text-muted">{words}</p>;
}

function FieldMenu({ fields, onPick }: { fields: string[]; onPick: (tag: string) => void }) {
  const [open, setOpen] = useState(false);
  const options: [string, string][] = [
    ["First name", "{{first_name|there}}"],
    ["Last name", "{{last_name}}"],
    ["Email", "{{email}}"],
    ...fields.map((f): [string, string] => [f, `{{fields.${f}}}`]),
    ["Unsubscribe link", "{{unsubscribe_url}}"],
  ];
  return (
    <div className="relative">
      <button
        // Keep focus in the text box, so the tag goes where the cursor was.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 text-[13px] font-medium hover:bg-mist"
      >
        <Braces size={14} /> Insert personal field
      </button>
      {open && (
        <ul className="absolute right-0 z-10 mt-1 max-h-72 w-56 overflow-y-auto rounded-xl border border-line bg-surface p-1 shadow-lg">
          {options.map(([label, tag]) => (
            <li key={tag}>
              <button
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onPick(tag);
                  setOpen(false);
                }}
                className="flex w-full flex-col rounded-lg px-3 py-1.5 text-left hover:bg-mist"
              >
                <span className="text-[13px] font-medium">{label}</span>
                <code className="text-[11px] text-muted">{tag}</code>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
