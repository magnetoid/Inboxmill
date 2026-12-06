"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowLeft, ArrowUp, Braces, Heading, Image as ImageIcon, Minus, MoveVertical, RectangleHorizontal, Trash2, Type, X } from "lucide-react";
import type { Block } from "@/lib/email/blocks";
import type { Filter } from "@/lib/contacts/filter-types";
import { emptyFilter } from "@/lib/contacts/filter-types";
import { FilterBuilder } from "@/components/filter-builder";
import { previewCount } from "@/app/(app)/audience/actions";
import { saveDraftAction, sendInfoAction, sendTestAction, startCampaignAction, type DraftPatch } from "../../actions";
import { Preview } from "./preview";

type Draft = { id: string; name: string; subject: string; previewText: string; mode: "blocks" | "html"; blocks: Block[]; html: string; filter: Filter | null };
type Saved = { id: string; name: string; filter: Filter; count: number };

const input = "h-9 w-full rounded-lg border border-line bg-surface px-3 text-[13px]";
const area = "w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px] leading-relaxed";
const newId = () => Math.random().toString(36).slice(2, 10);

const blank: Record<Block["type"], () => Block> = {
  heading: () => ({ id: newId(), type: "heading", text: "", align: "left" }),
  text: () => ({ id: newId(), type: "text", text: "" }),
  image: () => ({ id: newId(), type: "image", src: "", alt: "" }),
  button: () => ({ id: newId(), type: "button", label: "Shop now", href: "" }),
  divider: () => ({ id: newId(), type: "divider" }),
  spacer: () => ({ id: newId(), type: "spacer", size: "m" }),
};
const blockMeta: Record<Block["type"], [string, typeof Type]> = {
  heading: ["Heading", Heading],
  text: ["Text", Type],
  image: ["Image", ImageIcon],
  button: ["Button", RectangleHorizontal],
  divider: ["Divider", Minus],
  spacer: ["Space", MoveVertical],
};

const isUrl = (u: string | undefined) => !!u && /^https?:\/\/\S+$/i.test(u);
const validBlock = (b: Block) =>
  b.type === "image" ? isUrl(b.src) && (!b.href || isUrl(b.href)) : b.type === "button" ? isUrl(b.href) && b.label.trim() !== "" : true;

/** Where "Insert personal field" puts the tag: the last text box the owner typed in. */
type Target = { el: HTMLInputElement | HTMLTextAreaElement; set: (v: string) => void } | null;

export function Editor({ campaign, savedFilters, fields, flow = null }: { campaign: Draft; savedFilters: Saved[]; fields: string[]; flow?: { id: string; name: string } | null }) {
  const [d, setD] = useState<Draft>(campaign);
  const [status, setStatus] = useState<"saved" | "saving" | "dirty" | { error: string }>("saved");
  const [test, setTest] = useState<{ ok: string } | { error: string } | null>(null);
  const [testing, startTest] = useTransition();
  const [sending, setSending] = useState(false);
  const target = useRef<Target>(null);
  const first = useRef(true);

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
    const t = setTimeout(async () => {
      setStatus("saving");
      const ok = d.blocks.every(validBlock);
      const patch: DraftPatch = { name: d.name, subject: d.subject, previewText: d.previewText, mode: d.mode, html: d.html, filter: d.filter, ...(ok ? { blocks: d.blocks } : {}) };
      const r = await saveDraftAction(d.id, patch);
      if ("error" in r) setStatus({ error: r.error });
      else setStatus(ok ? "saved" : { error: "Blocks not saved: give every image and button a link that starts with https://." });
    }, 1000);
    return () => clearTimeout(t);
  }, [d]);

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));
  const setBlock = (i: number, b: Block) => setD((x) => ({ ...x, blocks: x.blocks.map((o, j) => (j === i ? b : o)) }));
  const move = (i: number, by: number) =>
    setD((x) => {
      const b = [...x.blocks];
      const j = i + by;
      if (j < 0 || j >= b.length) return x;
      [b[i], b[j]] = [b[j], b[i]];
      return { ...x, blocks: b };
    });
  const track = (set: (v: string) => void) => ({
    onFocus: (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => (target.current = { el: e.currentTarget, set }),
  });
  const insertTag = (tag: string) => {
    const t = target.current;
    if (!t) return;
    const { el } = t;
    const at = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? at;
    t.set(el.value.slice(0, at) + tag + el.value.slice(end));
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(at + tag.length, at + tag.length);
    });
  };

  const chooseAudience = (v: string) => {
    setAudience(v);
    if (v === "all") set("filter", null);
    else if (v === "custom") set("filter", d.filter ?? emptyFilter());
    else set("filter", savedFilters.find((s) => s.id === v)!.filter);
  };

  const saveLabel = typeof status === "object" ? status.error : status === "saved" ? "Saved" : "Saving";

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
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
        <div className="flex items-center gap-2">
          {test && <span role="status" className={`text-[13px] ${"error" in test ? "text-stamp" : "text-leaf"}`}>{"error" in test ? test.error : test.ok}</span>}
          <button
            disabled={testing}
            onClick={() => startTest(async () => setTest(await sendTestAction(d.id)))}
            className="inline-flex h-9 items-center rounded-lg border border-line bg-surface px-3.5 text-[13px] font-semibold hover:bg-mist disabled:opacity-50"
          >
            {testing ? "Sending" : "Send a test"}
          </button>
          {flow ? (
            <Link href={`/flows/${flow.id}`} className="inline-flex h-9 items-center rounded-lg bg-blue px-3.5 text-[13px] font-semibold text-white hover:bg-[#1b39c4]">
              Back to the flow
            </Link>
          ) : (
            <button onClick={() => setSending(true)} className="inline-flex h-9 items-center rounded-lg bg-blue px-3.5 text-[13px] font-semibold text-white hover:bg-[#1b39c4]">
              Continue to send
            </button>
          )}
        </div>
      </div>

      {sending && (
        <SendDialog
          id={d.id}
          onClose={() => setSending(false)}
          save={async () => {
            if (!d.blocks.every(validBlock)) return "Give every image and button a link that starts with https:// first.";
            const r = await saveDraftAction(d.id, { name: d.name, subject: d.subject, previewText: d.previewText, mode: d.mode, blocks: d.blocks, html: d.html, filter: d.filter });
            return "error" in r ? r.error : null;
          }}
        />
      )}

      <div className="grid gap-5 xl:grid-cols-[300px_minmax(0,1fr)_minmax(0,1fr)]">
        {/* Left: envelope and audience */}
        <section aria-label="Details" className="space-y-4 self-start rounded-2xl border border-line bg-surface p-5">
          <label className="block">
            <span className="mb-1 block text-[13px] font-medium">Subject</span>
            <input value={d.subject} onChange={(e) => set("subject", e.target.value)} {...track((v) => set("subject", v))} className={input} />
          </label>
          <label className="block">
            <span className="mb-1 block text-[13px] font-medium">Preview text</span>
            <input value={d.previewText} onChange={(e) => set("previewText", e.target.value)} {...track((v) => set("previewText", v))} className={input} />
            <span className="mt-1 block text-xs text-muted">Shown after the subject in most inboxes.</span>
          </label>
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
            {audience === "custom" ? (
              <div className="mt-3">
                <FilterBuilder value={d.filter ?? emptyFilter()} onChange={(f) => set("filter", f)} fields={fields} />
              </div>
            ) : (
              <AudienceCount filter={d.filter} />
            )}
          </div>
          )}
        </section>

        {/* Middle: content */}
        <section aria-label="Content" className="space-y-3">
          <div className="flex items-center justify-between">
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
            <FieldMenu fields={fields} onPick={insertTag} />
          </div>

          {d.mode === "html" ? (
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
            <>
              {d.blocks.map((b, i) => (
                <BlockCard
                  key={b.id}
                  b={b}
                  onChange={(nb) => setBlock(i, nb)}
                  track={track}
                  onUp={i > 0 ? () => move(i, -1) : undefined}
                  onDown={i < d.blocks.length - 1 ? () => move(i, 1) : undefined}
                  onDelete={() => setD((x) => ({ ...x, blocks: x.blocks.filter((_, j) => j !== i) }))}
                />
              ))}
              <div className="rounded-2xl border border-dashed border-line p-3">
                <p className="mb-2 text-xs font-medium text-muted">Add a block</p>
                <div className="flex flex-wrap gap-1.5">
                  {(Object.keys(blank) as Block["type"][]).map((t) => {
                    const [label, Icon] = blockMeta[t];
                    return (
                      <button
                        key={t}
                        onClick={() => setD((x) => ({ ...x, blocks: [...x.blocks, blank[t]()] }))}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 text-[13px] font-medium hover:border-blue hover:text-blue"
                      >
                        <Icon size={14} /> {label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}
        </section>

        {/* Right: preview */}
        <section aria-label="Preview">
          <Preview mode={d.mode} blocks={d.blocks} html={d.html} previewText={d.previewText} subject={d.subject} />
        </section>
      </div>
    </div>
  );
}

const pad = (n: number) => String(n).padStart(2, "0");
const localInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

function SendDialog({ id, onClose, save }: { id: string; onClose: () => void; save: () => Promise<string | null> }) {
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
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => {
      stale = true;
      window.removeEventListener("keydown", esc);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const n = info?.recipients ?? 0;
  const people = `${n.toLocaleString("en-IE")} ${n === 1 ? "person" : "people"}`;
  const blocked = !info ? null : !info.from ? "Connect a mail provider in Settings first." : n === 0 ? "Nobody matches. Choose who gets this campaign." : null;

  return (
    <div className="fixed inset-0 z-20 grid place-items-center bg-ink/40 p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Send campaign" onClick={(e) => e.stopPropagation()} className="w-full max-w-md space-y-4 rounded-2xl bg-surface p-6 shadow-xl">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-xl font-semibold">Send campaign</h2>
          <button type="button" aria-label="Close" onClick={onClose} className="grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-mist">
            <X size={17} />
          </button>
        </div>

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

        <div className="flex gap-2">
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
            className="inline-flex h-9 items-center rounded-lg bg-blue px-3.5 text-[13px] font-semibold text-white hover:bg-[#1b39c4] disabled:opacity-50"
          >
            {pending ? "Starting" : when === "later" ? `Schedule for ${people}` : `Send to ${people}`}
          </button>
          <button onClick={onClose} className="inline-flex h-9 items-center rounded-lg border border-line px-3.5 text-[13px] font-semibold hover:bg-mist">
            Not yet
          </button>
        </div>
      </div>
    </div>
  );
}

function AudienceCount({ filter }: { filter: Filter | null }) {
  const [n, setN] = useState<number | null>(null);
  const key = JSON.stringify(filter);
  useEffect(() => {
    let stale = false;
    previewCount(JSON.parse(key)).then((v) => !stale && setN(v), () => !stale && setN(null));
    return () => {
      stale = true;
    };
  }, [key]);
  return (
    <p className="num mt-2 text-[13px] text-muted">
      {n === null ? "Counting" : <><span className="font-semibold text-ink">{n.toLocaleString("en-IE")}</span> {n === 1 ? "person" : "people"} will get this</>}
    </p>
  );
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

type Track = (set: (v: string) => void) => { onFocus: (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => void };

function BlockCard({ b, onChange, track, onUp, onDown, onDelete }: { b: Block; onChange: (b: Block) => void; track: Track; onUp?: () => void; onDown?: () => void; onDelete: () => void }) {
  const [label, Icon] = blockMeta[b.type];
  const tool = "grid h-7 w-7 place-items-center rounded-md text-muted hover:bg-mist hover:text-ink disabled:opacity-30";
  const badUrl = (u: string | undefined) => !!u && !/^https?:\/\/\S+$/i.test(u);
  const urlHint = <span className="mt-1 block text-xs text-stamp">Use a link that starts with http:// or https://.</span>;

  return (
    <div className="rounded-2xl border border-line bg-surface p-4">
      <div className="mb-2 flex items-center justify-between">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted">
          <Icon size={13} /> {label}
        </span>
        <span className="flex gap-0.5">
          <button aria-label="Move up" disabled={!onUp} onClick={onUp} className={tool}><ArrowUp size={14} /></button>
          <button aria-label="Move down" disabled={!onDown} onClick={onDown} className={tool}><ArrowDown size={14} /></button>
          <button aria-label="Delete block" onClick={onDelete} className={tool}><Trash2 size={14} /></button>
        </span>
      </div>

      {b.type === "heading" && (
        <div className="flex gap-2">
          <input aria-label="Heading" value={b.text} onChange={(e) => onChange({ ...b, text: e.target.value })} {...track((v) => onChange({ ...b, text: v }))} className={`${input} font-semibold`} />
          <select aria-label="Alignment" value={b.align} onChange={(e) => onChange({ ...b, align: e.target.value as "left" | "center" })} className={`${input} w-28`}>
            <option value="left">Left</option>
            <option value="center">Centre</option>
          </select>
        </div>
      )}
      {b.type === "text" && (
        <>
          <textarea aria-label="Text" value={b.text} rows={Math.max(3, b.text.split("\n").length + 1)} onChange={(e) => onChange({ ...b, text: e.target.value })} {...track((v) => onChange({ ...b, text: v }))} className={area} />
          <span className="mt-1 block text-xs text-muted">Leave an empty line between paragraphs. Write links as [label](https://…).</span>
        </>
      )}
      {b.type === "image" && (
        <div className="grid gap-2">
          <input aria-label="Image address" placeholder="https://… image address" value={b.src} onChange={(e) => onChange({ ...b, src: e.target.value })} className={input} />
          {badUrl(b.src) && urlHint}
          <input aria-label="Image description" placeholder="Describe the image for people who cannot see it" value={b.alt} onChange={(e) => onChange({ ...b, alt: e.target.value })} className={input} />
          <input aria-label="Image link" placeholder="Link when clicked (optional)" value={b.href ?? ""} onChange={(e) => onChange({ ...b, href: e.target.value || undefined })} className={input} />
          {badUrl(b.href) && urlHint}
        </div>
      )}
      {b.type === "button" && (
        <div className="grid gap-2 sm:grid-cols-2">
          <input aria-label="Button label" value={b.label} onChange={(e) => onChange({ ...b, label: e.target.value })} {...track((v) => onChange({ ...b, label: v }))} className={input} />
          <input aria-label="Button link" placeholder="https://…" value={b.href} onChange={(e) => onChange({ ...b, href: e.target.value })} className={input} />
          {badUrl(b.href) && <span className="sm:col-span-2">{urlHint}</span>}
        </div>
      )}
      {b.type === "spacer" && (
        <select aria-label="Space size" value={b.size} onChange={(e) => onChange({ ...b, size: e.target.value as "s" | "m" | "l" })} className={`${input} w-40`}>
          <option value="s">Small</option>
          <option value="m">Medium</option>
          <option value="l">Large</option>
        </select>
      )}
      {b.type === "divider" && <hr className="border-line" />}
    </div>
  );
}
