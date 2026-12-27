"use client";
import { useConfirm } from "@/components/confirm";
import { SEND_ONLY, useCan } from "@/components/role";
import { useFormat, useT } from "@/components/i18n";
import { m, type T } from "@/lib/i18n/translate";
import type { Format } from "@/lib/format";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, ArrowLeft, ArrowRight, Braces, Check, ChevronRight, LayoutTemplate, Redo2, Undo2 } from "lucide-react";
import { HOLDOUT_CHOICES, heldOf } from "@/lib/campaigns/holdout-types";
import type { Block } from "@/lib/email/blocks";
import type { Filter } from "@/lib/contacts/filter-types";
import { emptyFilter } from "@/lib/contacts/filter-types";
import { FilterBuilder } from "@/components/filter-builder";
import { previewCount } from "@/app/(app)/audience/actions";
import { findingText } from "@/lib/campaigns/preflight-types";
import { brokenLinksAction, checkAction, type CheckView, saveDraftAction, sendInfoAction, sendTestAction, startCampaignAction, type DraftPatch } from "../../actions";
import { resolveTheme, type Brand, type ThemePatch } from "@/lib/email/theme";
import type { AbTest, CouponSettings } from "@/db/schema";
import type { SendTime } from "@/lib/campaigns/timing-types";
import { copyBlock, findBlock, insertBlocks, mapBlocks, replaceBlock, sameBlock, spotAfter } from "@/lib/email/tree";
import { blocksSaving, newId } from "./blank";
import { BuilderProvider } from "./builder";
import { Canvas } from "./canvas";
import { SidePanel } from "./side-panel";
import { Inspector, ThemeFields } from "./inspector";
import { Preview } from "./preview";
import { SavedBlocksDialog, SavedPart, type SavedBlockView } from "./saved-blocks";
import { SubjectIdeas } from "./subject-ideas";
import { fieldOptions, firstName } from "./fields";
import { TemplatesDialog } from "./templates-dialog";

type Draft = {
  id: string;
  name: string;
  subject: string;
  previewText: string;
  mode: "blocks" | "html";
  blocks: Block[];
  html: string;
  styles: ThemePatch | null;
  filter: Filter | null;
  topicId: string | null;
  channel: "email" | "sms" | "whatsapp";
  text: string;
  abTest: AbTest | null;
  coupon: CouponSettings | null;
  couponCode: string | null;
  sendTime: SendTime;
  sendHour: number;
  ignoreLimit: boolean;
  resendOf: string | null;
  holdoutPercent: number;
  /** Which version's blocks are in `blocks`. While it is B, A's wait in abTest.blocksB; only the design step shows B. */
  side: "a" | "b";
};
const turned = (d: Draft, side: "a" | "b"): Draft => (d.side === side || !d.abTest?.blocksB ? { ...d, side: d.abTest?.blocksB ? d.side : "a" } : { ...d, side, blocks: d.abTest.blocksB as Block[], abTest: { ...d.abTest, blocksB: d.blocks } });
/** What is wrong in either version of the content. */
const badBlock = (d: Draft) => [...d.blocks, ...((d.abTest?.blocksB ?? []) as Block[])].map(blocksSaving).find(Boolean);
type TopicChoice = { id: string; name: string };

/** What is saved. Blocks that are not valid yet are left out, so the rest still saves. */
const patchOf = (shown: Draft, withBlocks = true): DraftPatch => {
  const d = turned(shown, "a");
  return {
  name: d.name,
  subject: d.subject,
  previewText: d.previewText,
  mode: d.mode,
  html: d.html,
  styles: d.styles,
  filter: d.filter,
  topicId: d.topicId,
  text: d.text,
  coupon: d.coupon,
  sendTime: d.sendTime,
  sendHour: d.sendHour,
  ignoreLimit: d.ignoreLimit,
  holdoutPercent: d.holdoutPercent,
  ...(withBlocks ? { blocks: d.blocks, abTest: d.abTest } : {}),
  };
};
type Saved = { id: string; name: string; filter: Filter; count: number };

const input = "h-9 w-full rounded-lg border border-line bg-surface px-3 text-[13px]";
const area = "w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px] leading-relaxed";
type Content = { blocks: Block[]; styles: ThemePatch | null };
type Step = 1 | 2 | 3;
const STEP_OF: Record<string, Step> = { setup: 1, design: 2, review: 3 };

/** Which blocks there are, and in what order. */
const shape = (blocks: Block[]): string => JSON.stringify(blocks.map((b) => (b.type === "columns" ? [b.id, b.columns.map((x) => x.map((y) => y.id))] : b.id)));

export function Editor({ campaign, savedFilters, fields, brand, flow = null, initialStep, ownerEmail = "", topics = [], couponShop = "none", janus = false, savedBlocks = [], resendName = null, limitHours = null }: { campaign: Draft; savedFilters: Saved[]; fields: string[]; brand: Brand; flow?: { id: string; name: string } | null; initialStep?: string; ownerEmail?: string; topics?: TopicChoice[]; couponShop?: CouponShop; /** Janus is connected. */ janus?: boolean; savedBlocks?: SavedBlockView[]; resendName?: string | null; limitHours?: number | null }) {
  const t = useT();
  const f = useFormat();
  const [d, setD] = useState<Draft>(campaign);
  const [step, setStep] = useState<Step>(STEP_OF[initialStep ?? ""] ?? 1);
  const [status, setStatus] = useState<"saved" | "saving" | "dirty" | { error: string }>("saved");
  const [test, setTest] = useState<{ ok: string } | { error: string } | null>(null);
  const [testing, startTest] = useTransition();
  const [testTo, setTestTo] = useState(campaign.channel === "email" ? ownerEmail : "");
  const [selected, setSelected] = useState<string | null>(null);
  const [view, setView] = useState<"design" | "preview">("design");
  const [looking, setLooking] = useState<"a" | "b">("a");
  const [templates, setTemplates] = useState(false);
  const [kept, setKept] = useState(savedBlocks);
  const [keeping, setKeeping] = useState(false);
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
    const timer = setTimeout(async () => {
      unsaved.current = null;
      setStatus("saving");
      const bad = badBlock(d);
      const ok = !bad;
      const patch = patchOf(d, ok);
      const r = await saveDraftAction(d.id, patch).catch(() => ({ error: t("Not saved. Check your connection, then change something to try again.") }));
      if ("error" in r) setStatus({ error: r.error });
      else setStatus(ok ? "saved" : { error: t("Blocks not saved. {problem}", { problem: t(bad ?? "") }) });
    }, 1000);
    return () => clearTimeout(timer);
  }, [d]);

  // Leaving within that second must not lose it.
  useEffect(
    () => () => {
      const x = unsaved.current;
      if (x) void saveDraftAction(x.id, patchOf(x, !badBlock(x))).catch(() => {});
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

  /** A saved block was changed from here: the other copies in this email, in both versions, follow as they do in other drafts. */
  const pushed = (was: SavedBlockView, now: Block) => {
    const follow = (list: Block[]) => mapBlocks(list, (b) => (b.saved === was.id && b.id !== now.id && sameBlock(b, was.block) ? ({ ...copyBlock(now, newId), id: b.id, saved: was.id } as Block) : b));
    change({ blocks: follow(latest.current.blocks) });
    setD((x) => (x.abTest?.blocksB ? { ...x, abTest: { ...x.abTest, blocksB: follow(x.abTest.blocksB as Block[]) } } : x));
  };
  const ofCampaign = { id: d.id, coupon: d.coupon };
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

  const saveLabel = typeof status === "object" ? t(status.error) : status === "saved" ? t("Saved") : t("Saving");
  const steps = [
    { n: 1, key: "setup", label: t("Setup") },
    { n: 2, key: "design", label: d.channel === "email" ? t("Design") : t("Message") },
    { n: 3, key: "review", label: flow ? t("Review") : t("Review and send") },
  ] as const;
  const showSide = (side: "a" | "b") => {
    if (d.side === side) return;
    // Undo belongs to the version it was made in.
    past.current = [];
    future.current = [];
    lastChange.current = 0;
    setSelected(null);
    insert.current = null;
    setD((x) => turned(x, side));
  };
  const go = (n: Step) => {
    showSide("a");
    insert.current = null;
    setStep(n);
    setSelected(null);
    setView("design");
    window.history.replaceState(null, "", `?step=${steps[n - 1].key}`);
    window.scrollTo({ top: 0 });
  };
  const save = async () => {
    const bad = badBlock(d);
    if (bad) return t(bad);
    const r = await saveDraftAction(d.id, patchOf(d));
    return "error" in r ? r.error : null;
  };
  const audienceName = d.resendOf ? t("People who did not open {name}", { name: resendName ?? "" }) : !d.filter ? t("Everyone subscribed") : audience === "custom" ? t("A custom filter") : (savedFilters.find((x) => x.id === audience)?.name ?? t("A filter"));
  const isText = d.channel !== "email";
  const channelName = d.channel === "sms" ? "SMS" : "WhatsApp";
  const bad = badBlock(d);
  const contentProblem = isText ? (d.text.trim() ? null : t("The message is empty.")) : d.mode === "html" ? (d.html.trim() ? null : t("The email has no content yet.")) : !d.blocks.length ? t("The email has no blocks yet.") : bad ? t(bad) : null;

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <Link href={flow ? `/flows/${flow.id}` : "/campaigns"} aria-label={flow ? t("Back to the flow") : t("Back to campaigns")} className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-muted hover:bg-surface hover:text-ink">
            <ArrowLeft size={17} />
          </Link>
          <input
            aria-label={t("Campaign name")}
            value={d.name}
            onChange={(e) => set("name", e.target.value)}
            className="min-w-0 rounded-lg bg-transparent px-2 py-1 font-display text-[24px] font-semibold tracking-tight hover:bg-surface focus:bg-surface"
          />
          <span role="status" className={`shrink-0 text-xs ${typeof status === "object" ? "text-stamp" : "text-muted"}`}>
            {saveLabel}
          </span>
        </div>
      </div>

      <nav aria-label={t("Steps")} className="mb-6">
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
        <section aria-label={t("Setup")} className="mx-auto max-w-2xl space-y-5 rounded-2xl border border-line bg-surface p-6">
          <div>
            <h2 className="font-display text-lg font-semibold">{isText ? t("Who gets this {channel} message", { channel: channelName }) : t("Who gets it, and what they see in their inbox")}</h2>
            <p className="text-[13px] text-muted">
              {isText && <>{t("Only people with a phone number who agreed to {channel} get it.", { channel: channelName })} </>}
              {t("You can come back and change this at any time before it is sent.")}
            </p>
          </div>
          {!isText && (
          <>
          <label className="block">
            <span className="mb-1 block text-[13px] font-medium">{t("Subject")}</span>
            <input value={d.subject} onChange={(e) => set("subject", e.target.value)} {...track((v) => set("subject", v))} className={input} placeholder={t("New teas for {name}", { name: firstName(t) })} />
          </label>
          <label className="block">
            <span className="mb-1 block text-[13px] font-medium">{t("Preview text")}</span>
            <input value={d.previewText} onChange={(e) => set("previewText", e.target.value)} {...track((v) => set("previewText", v))} className={input} />
            <span className="mt-1 block text-xs text-muted">{t("Shown after the subject in most inboxes.")}</span>
          </label>
          <div className="flex flex-wrap items-start justify-between gap-2">
            {janus ? <SubjectIdeas id={d.id} save={save} onUse={(x) => setD((now) => ({ ...now, subject: x.subject, previewText: x.preview || now.previewText }))} /> : <span />}
            <FieldMenu fields={fields} onPick={insertTag} />
          </div>
          {!flow && <AbFields value={d.abTest} onChange={(next) => setD((x) => ({ ...x, abTest: next(x.abTest) }))} track={track} blocks={d.mode === "blocks" ? d.blocks : null} />}
          </>
          )}
          {(couponShop !== "none" || d.coupon) && <CouponFields value={d.coupon} code={d.couponCode} shop={couponShop} flow={!!flow} onChange={(v) => set("coupon", v)} />}
          {flow ? (
            <p className="rounded-xl bg-mist px-3 py-2.5 text-[13px] text-muted">
              {t.rich("This email belongs to the flow <b>{name}</b>. It goes to each person when they reach its step, so it has no audience of its own.", { name: flow.name, b: (c) => <span className="font-medium text-ink">{c}</span> })}
            </p>
          ) : d.resendOf ? (
            <div className="rounded-xl bg-mist px-3 py-2.5 text-[13px] text-muted">
              {d.filter
                ? t.rich("Goes to people who got <b>{name}</b> and did not open it, and match the filter an agent set. Change the subject: the first one did not catch their eye.", { name: resendName ?? "", b: (c) => <span className="font-medium text-ink">{c}</span> })
                : t.rich("Goes to people who got <b>{name}</b> and did not open it. Change the subject: the first one did not catch their eye.", { name: resendName ?? "", b: (c) => <span className="font-medium text-ink">{c}</span> })}
              <AudienceCount filter={d.filter} topicId={d.topicId} channel={d.channel} resendOf={d.resendOf} />
            </div>
          ) : (
            <div>
              <label className="block">
                <span className="mb-1 block text-[13px] font-medium">{t("Send to##people")}</span>
                <select value={audience} onChange={(e) => chooseAudience(e.target.value)} className={input}>
                  <option value="all">{isText ? t("Everyone who agreed to {channel}", { channel: channelName }) : t("Everyone subscribed")}</option>
                  {savedFilters.length > 0 && (
                    <optgroup label={t("Saved filters")}>
                      {savedFilters.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  <option value="custom">{t("Custom filter")}</option>
                </select>
              </label>
              {audience === "custom" && (
                <div className="mt-3">
                  <FilterBuilder value={d.filter ?? emptyFilter()} onChange={(f) => set("filter", f)} fields={fields} />
                </div>
              )}
              <AudienceCount filter={d.filter} topicId={d.topicId} channel={d.channel} />
              {topics.length > 0 && (
                <label className="mt-4 block">
                  <span className="mb-1 block text-[13px] font-medium">{t("Topic")}</span>
                  <select value={d.topicId ?? ""} onChange={(e) => set("topicId", e.target.value || null)} className={input}>
                    <option value="">{t("None: everyone in the audience")}</option>
                    {topics.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                  </select>
                  <span className="mt-1 block text-xs text-muted">{t("People who said no to this topic do not get the campaign.")}</span>
                </label>
              )}
            </div>
          )}
          <div className="flex justify-end border-t border-line pt-4">
            <button type="button" onClick={() => go(2)} className={primaryButton}>
              {isText ? t("Next: message") : t("Next: design")} <ArrowRight size={15} />
            </button>
          </div>
        </section>
      )}

      {step === 2 && isText && (
        <>
          <TextComposer channel={channelName} value={d.text} onChange={(v) => set("text", v)} track={track} fields={fields} onPick={insertTag} />
          <div className="mx-auto mt-5 flex max-w-2xl justify-between border-t border-line pt-4">
            <button type="button" onClick={() => go(1)} className={quietButton}>
              <ArrowLeft size={15} /> {t("Back: setup")}
            </button>
            <button type="button" onClick={() => go(3)} className={primaryButton}>
              {t("Next: review and send")} <ArrowRight size={15} />
            </button>
          </div>
        </>
      )}

      {step === 2 && !isText && (
        <>
          <BuilderProvider key={d.side} shop={couponShop !== "none"} blocks={d.blocks} theme={theme} brand={brand} selected={selected} onSelect={setSelected} onChange={(blocks) => change({ blocks })} track={trackInsert} trackBlock={trackBlock} onSaved={() => setKeeping(true)}>
          <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_300px]">
            <section aria-label={t("Content")} className="space-y-3">
              {d.abTest?.blocksB && d.mode === "blocks" && <SideSwitch side={d.side} onChange={showSide} />}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex rounded-lg bg-mist p-0.5" role="radiogroup" aria-label={t("Content type")}>
                  {(["blocks", "html"] as const).map((k) => (
                    <button
                      key={k}
                      role="radio"
                      aria-checked={d.mode === k}
                      onClick={() => set("mode", k)}
                      className={`rounded-md px-2.5 py-1 text-xs font-semibold ${d.mode === k ? "bg-surface shadow-sm" : "text-muted"}`}
                    >
                      {k === "blocks" ? t("Blocks") : t("Paste HTML instead")}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {d.mode === "blocks" && (
                    <>
                      <button aria-label={t("Undo")} title={t("Undo")} disabled={!past.current.length} onClick={undo} className={iconButton}><Undo2 size={15} /></button>
                      <button aria-label={t("Redo")} title={t("Redo")} disabled={!future.current.length} onClick={redo} className={iconButton}><Redo2 size={15} /></button>
                      <button onClick={() => setTemplates(true)} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 text-[13px] font-medium hover:bg-mist"><LayoutTemplate size={14} /> {t("Templates")}</button>
                    </>
                  )}
                  <FieldMenu fields={fields} onPick={insertTag} />
                  <button aria-pressed={view === "preview"} onClick={() => setView(view === "preview" ? "design" : "preview")} className="inline-flex h-8 items-center rounded-lg border border-line bg-surface px-2.5 text-[13px] font-medium hover:bg-mist">
                    {view === "preview" ? t("Back to editing") : t("Preview")}
                  </button>
                </div>
              </div>

              {view === "preview" ? (
                <Preview mode={d.mode} blocks={d.blocks} html={d.html} previewText={(d.side === "b" && d.abTest?.previewTextB) || d.previewText} subject={(d.side === "b" && d.abTest?.subjectB) || d.subject} styles={d.styles} campaign={ofCampaign} />
              ) : d.mode === "html" ? (
                <label className="block">
                  <span className="sr-only">HTML</span>
                  <textarea
                    value={d.html}
                    onChange={(e) => set("html", e.target.value)}
                    {...track((v) => set("html", v))}
                    rows={28}
                    spellCheck={false}
                    placeholder={HTML_HINT}
                    className={`${area} font-mono text-xs`}
                  />
                  <span className="mt-1 block text-xs text-muted">
                    {t.rich("Put <code>{tag}</code> where your unsubscribe link goes. Without it, a short unsubscribe line is added at the bottom.", { tag: "{{unsubscribe_url}}", code: (c) => <code>{c}</code> })}
                  </span>
                </label>
              ) : (
                <Canvas />
              )}
            </section>

            {d.mode === "blocks" && view === "design" && (
              <aside className="self-start lg:sticky lg:top-20">
                <SidePanel
                  block={chosen && (
                  <Inspector key={chosen.id} b={chosen} theme={theme} onChange={(b) => change({ blocks: replaceBlock(d.blocks, b) })} trackBlock={trackBlock} savedFilters={savedFilters}
                    saved={<SavedPart b={chosen} list={kept} onList={setKept} onChange={(b) => change({ blocks: replaceBlock(latest.current.blocks, b) })} onPushed={pushed} />}
                  />
                  )}
                  look={<section aria-label={t("Look")}>
                    <h2 className="mb-3 font-display text-base font-semibold">{t("Look of this email")}</h2>
                    <ThemeFields value={d.styles ?? {}} base={resolveTheme(brand.theme)} onChange={(v) => change({ styles: Object.keys(v).length ? v : null })} />
                    <p className="mt-3 text-xs text-muted">{t.rich("What you leave alone comes from your brand, in <a>Settings</a>.", { a: (c) => <Link href="/settings#brand" className="underline">{c}</Link> })}</p>
                  </section>}
                />
              </aside>
            )}
          </div>
          </BuilderProvider>
          <div className="mt-5 flex justify-between border-t border-line pt-4">
            <button type="button" onClick={() => go(1)} className={quietButton}>
              <ArrowLeft size={15} /> {t("Back: setup")}
            </button>
            <button type="button" onClick={() => go(3)} className={primaryButton}>
              {flow ? t("Next: review") : t("Next: review and send")} <ArrowRight size={15} />
            </button>
          </div>
        </>
      )}

      {step === 3 && (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
          <section aria-label={t("How it looks")}>
            {!isText && d.abTest && (
              <div className="mb-3">
                <SideSwitch side={looking} onChange={setLooking} />
              </div>
            )}
            {isText ? (
              <TextPreview channel={channelName} text={d.text} />
            ) : looking === "b" && d.abTest ? (
              <Preview key="b" mode={d.mode} blocks={(d.abTest.blocksB as Block[] | null | undefined) ?? d.blocks} html={d.html} previewText={d.abTest.previewTextB || d.previewText} subject={d.abTest.subjectB} styles={d.styles} campaign={ofCampaign} />
            ) : (
              <Preview key="a" mode={d.mode} blocks={d.blocks} html={d.html} previewText={d.previewText} subject={d.subject} styles={d.styles} campaign={ofCampaign} />
            )}
          </section>
          <div className="space-y-5 self-start lg:sticky lg:top-20">
            <section aria-label={t("Check")} className="rounded-2xl border border-line bg-surface p-5">
              <h2 className="mb-3 font-display text-base font-semibold">{t("Check before it goes")}</h2>
              <ul className="space-y-3 text-[13px]">
                {!isText && <CheckRow ok={!!d.subject.trim()} label={t("Subject")} value={d.subject.trim() || t("No subject yet")} onChange={() => go(1)} />}
                {!isText && d.abTest && (
                  <CheckRow
                    ok={!!d.abTest.subjectB.trim()}
                    label={t("A/B test")}
                    value={
                      !d.abTest.subjectB.trim()
                        ? t("No second subject yet")
                        : d.abTest.blocksB && d.mode === "blocks"
                          ? t("B: {subject}, with its own content. {percent}% get A or B; after {hours, plural, one {# hour} other {# hours}} the rest get the one with more {metric, select, clicks {clicks} other {opens}}.", { subject: d.abTest.subjectB, percent: d.abTest.testPercent, hours: d.abTest.waitHours, metric: d.abTest.metric })
                          : t("B: {subject}. {percent}% get A or B; after {hours, plural, one {# hour} other {# hours}} the rest get the one with more {metric, select, clicks {clicks} other {opens}}.", { subject: d.abTest.subjectB, percent: d.abTest.testPercent, hours: d.abTest.waitHours, metric: d.abTest.metric })
                    }
                    onChange={() => go(1)}
                  />
                )}
                {!isText && <CheckRow ok={!!d.previewText.trim()} label={t("Preview text")} value={d.previewText.trim() || t("None: inboxes show the start of the email")} onChange={() => go(1)} />}
                {!flow && <CheckRow ok label={t("Send to##people")} value={<>{d.topicId ? t("{audience}, topic {topic}.", { audience: audienceName, topic: topics.find((x) => x.id === d.topicId)?.name ?? "" }) : `${audienceName}.`} <AudienceCount filter={d.filter} topicId={d.topicId} channel={d.channel} resendOf={d.resendOf} inline /></>} onChange={() => go(1)} />}
                {(d.coupon || showsCoupon(d)) && (
                  <CheckRow
                    ok={!!d.coupon && couponShop === "ok"}
                    label={t("Discount code")}
                    value={!d.coupon ? t("The content shows {tag}, but no discount code is set", { tag: "{{coupon}}" }) : couponShop !== "ok" ? t(COUPON_SHOP[couponShop]) : d.coupon.each ? describeCoupon(t, f, d.coupon, !!flow) : `${d.couponCode ?? (flow ? t("Made when you turn the flow on") : t("Made when you send"))}: ${describeCoupon(t, f, d.coupon, !!flow)}`}
                    onChange={() => go(1)}
                  />
                )}
                <CheckRow ok={!contentProblem} label={isText ? t("Message") : t("Content")} value={contentProblem ?? (isText ? t("{chars, plural, one {# character} other {# characters}}, {parts, plural, one {# part} other {# parts}}", { chars: d.text.length, parts: segments(d.text) }) : d.mode === "html" ? t("Your own HTML") : t("{n, plural, one {# block} other {# blocks}}", { n: d.blocks.length }))} onChange={() => go(2)} />
              </ul>
              {!isText && status !== "dirty" && status !== "saving" && <MoreChecks key={JSON.stringify(test)} id={d.id} />}
              <div className="mt-4 space-y-2 border-t border-line pt-4">
                <label className="block">
                  <span className="mb-1 block text-[13px] font-medium">{t("Send a test to")}</span>
                  <input value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder={isText ? "+353 86 123 4567" : "you@example.com"} className={input} />
                  <span className="mt-1 block text-xs text-muted">{isText ? t("One phone number, with its country code.") : t("Up to 5 addresses, separated by commas.")}</span>
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <button disabled={testing} onClick={() => startTest(async () => setTest(await sendTestAction(d.id, testTo)))} className={quietButton}>
                    {testing ? t("Sending") : t("Send a test")}
                  </button>
                  {test && <span role="status" className={`text-[13px] ${"error" in test ? "text-stamp" : "text-leaf"}`}>{"error" in test ? t(test.error) : t(test.ok)}</span>}
                </div>
              </div>
            </section>
            {flow ? (
              <section className="rounded-2xl border border-line bg-surface p-5 text-[13px]">
                <p className="text-muted">{t.rich("This email goes out from the flow <b>{name}</b>, to each person when they reach its step.", { name: flow.name, b: (c) => <span className="font-medium text-ink">{c}</span> })}</p>
                <Link href={`/flows/${flow.id}`} className={`${primaryButton} mt-3`}>
                  {t("Back to the flow")}
                </Link>
              </section>
            ) : (
              <SendPanel id={d.id} save={save} holdout={d.holdoutPercent} timing={<>{!isText && <TimingFields d={d} limitHours={limitHours} onChange={(p) => setD((x) => ({ ...x, ...p }))} />}<HoldoutField value={d.holdoutPercent} onChange={(holdoutPercent) => setD((x) => ({ ...x, holdoutPercent }))} /></>} limitHours={isText || d.ignoreLimit ? null : limitHours} problem={isText ? contentProblem : !d.subject.trim() ? t("Add a subject first.") : d.abTest && !d.abTest.subjectB.trim() ? t("Write the second subject line for the A/B test.") : contentProblem} />
            )}
            <button type="button" onClick={() => go(2)} className={quietButton}>
              <ArrowLeft size={15} /> {t("Back: design")}
            </button>
          </div>
        </div>
      )}

      {keeping && (
        <SavedBlocksDialog
          list={kept}
          onList={setKept}
          onClose={() => setKeeping(false)}
          onUse={(b) => {
            const at = spotAfter(d.blocks, selected, b.type === "columns");
            change({ blocks: insertBlocks(d.blocks, [b], at.place, at.index) });
            setSelected(b.id);
            setKeeping(false);
          }}
        />
      )}
      {templates && (
        <TemplatesDialog
          brand={brand.theme}
          blocks={d.blocks}
          styles={d.styles}
          onClose={() => setTemplates(false)}
          onUse={(x) => {
            lastChange.current = 0;
            change({ blocks: x.blocks.map((b) => copyBlock(b, newId)), styles: x.styles });
            setSelected(null);
            setTemplates(false);
          }}
        />
      )}
    </div>
  );
}

/** Parts a text is billed as: 160 characters, or 70 with characters outside the GSM alphabet; longer texts go in parts of 153 or 67. */
function segments(text: string): number {
  if (!text) return 0;
  const gsm = /^[\n\r A-Za-z0-9@£$¥èéùìòÇØøÅå_ÆæßÉ!"#¤%&'()*+,\-./:;<=>?¡ÄÖÑÜ§¿äöñüà^{}\\[~\]|€]*$/.test(text);
  const [one, part] = gsm ? [160, 153] : [70, 67];
  return text.length <= one ? 1 : Math.ceil(text.length / part);
}

function TextComposer({ channel, value, onChange, track, fields, onPick }: { channel: string; value: string; onChange: (v: string) => void; track: (set: (v: string) => void) => object; fields: string[]; onPick: (tag: string) => void }) {
  const t = useT();
  const n = segments(value);
  return (
    <section aria-label={t("Message")} className="mx-auto max-w-2xl space-y-3 rounded-2xl border border-line bg-surface p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-lg font-semibold">{t("{channel} message", { channel })}</h2>
        <FieldMenu fields={fields} onPick={onPick} />
      </div>
      <label className="block">
        <span className="sr-only">{t("Message")}</span>
        <textarea value={value} onChange={(e) => onChange(e.target.value)} {...track(onChange)} rows={8} maxLength={1600} placeholder={t("Hi {name}, our winter teas are in. 10% off until Sunday.", { name: firstName(t) })} className={area} />
      </label>
      <p className="num text-xs text-muted">
        {channel === "SMS"
          ? t("{length, number} of {max, number} characters, sent as {n, plural, one {# part} other {# parts}}. Each part is billed.", { length: value.length, max: 1600, n })
          : t("{length, number} of {max, number} characters.", { length: value.length, max: 1600 })}{" "}
        {t("Personal fields make each message a little longer or shorter.")}
      </p>
      <p className="text-xs text-muted">{t("Say who you are, and how to stop: for example “Reply STOP to opt out”. Twilio takes a STOP reply and Inboxmill records it.")}</p>
    </section>
  );
}

function TextPreview({ channel, text }: { channel: string; text: string }) {
  const t = useT();
  const sample = text.replace(/\{\{\s*first_name(?:\|[^}]*)?\s*\}\}/g, "Alex").replace(/\{\{\s*last_name\s*\}\}/g, "Sample");
  return (
    <div className="mx-auto max-w-sm rounded-[2rem] border border-line bg-mist p-5">
      <p className="mb-3 text-center text-xs text-muted">{t("{channel}, as Alex would see it", { channel })}</p>
      <p className={`max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2.5 text-[14px] ${channel === "WhatsApp" ? "bg-[#dcf8c6]" : "bg-surface"}`}>{sample || t("No message yet")}</p>
    </div>
  );
}

type CouponShop = "ok" | "none" | "unsupported";
const COUPON_SHOP: Record<Exclude<CouponShop, "ok">, string> = {
  none: m("Connect a WooCommerce or Shopify shop in Settings: the code is made in your shop."),
  unsupported: m("Discount codes work with WooCommerce and Shopify shops for now."),
};
const COUPON_DEFAULT: CouponSettings = { type: "percent", amount: 10, days: 14 };
const showsCoupon = (d: Draft) => /\{\{\s*coupon(_expires)?\b|"type":"coupon"|"ends":"coupon"/.test([d.subject, d.previewText, d.text, d.html, JSON.stringify(d.blocks), d.abTest?.subjectB ?? "", JSON.stringify(d.abTest?.blocksB ?? "")].join(" "));
const describeCoupon = (t: T, f: Format, c: CouponSettings, flow = false) => {
  const amount = c.type === "percent" ? `${f.number(c.amount)}%` : f.number(c.amount, { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false });
  if (c.each) return t("{amount} off, a code for each person, valid {days, plural, one {# day} other {# days}} from when they get it", { amount, days: c.days });
  return flow ? t("{amount} off", { amount }) : t("{amount} off, valid {days, plural, one {# day} other {# days}}", { amount, days: c.days });
};
/** German nouns keep their capital inside a sentence. */
const lower = (t: T, s: string) => (t.locale === "de" ? s : s.toLowerCase());
const HTML_HINT = "<html>…</html>";

/** A discount code: off, or what it takes off and for how long. Made in the shop when the sending starts. */
function CouponFields({ value, code, shop, flow, onChange }: { value: CouponSettings | null; code: string | null; shop: CouponShop; flow: boolean; onChange: (v: CouponSettings | null) => void }) {
  const t = useT();
  const c = value ?? COUPON_DEFAULT;
  const put = (p: Partial<CouponSettings>) => onChange({ ...c, ...p });
  const made = !!code;
  return (
    <fieldset className="rounded-xl border border-line p-4">
      <label className="flex items-center gap-2 text-[13px] font-medium">
        <input type="checkbox" checked={!!value} disabled={made} onChange={(e) => onChange(e.target.checked ? c : null)} className="accent-blue" />
        {t("Add a discount code")}
      </label>
      {value && (
        <div className="mt-3 space-y-3">
          <label className="flex items-start gap-2 text-[13px]">
            <input type="checkbox" checked={!!c.each} disabled={made} onChange={(e) => put({ each: e.target.checked || undefined })} className="mt-0.5 accent-blue" />
            <span>
              {t("A code of their own for each person")}
              <span className="block text-xs text-muted">{t("It works once, and its days start when that person's email goes out. Nobody can pass it around.")}</span>
            </span>
          </label>
          <div className={`grid gap-3 ${flow && !c.each ? "sm:grid-cols-2" : "sm:grid-cols-3"}`}>
            <label className="block">
              <span className="mb-1 block text-[13px] font-medium">{t("Takes off")}</span>
              <select value={c.type} disabled={made} onChange={(e) => put({ type: e.target.value as CouponSettings["type"] })} className={input}>
                <option value="percent">{t("A percentage")}</option>
                <option value="fixed">{t("A fixed amount")}</option>
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-[13px] font-medium">{c.type === "percent" ? t("Percent") : t("Amount")}</span>
              <input type="number" min={c.type === "percent" ? 1 : 0.01} max={c.type === "percent" ? 100 : 100000} step={c.type === "percent" ? 1 : 0.01} disabled={made} value={c.amount} onChange={(e) => put({ amount: Number(e.target.value) })} className={`${input} num`} />
            </label>
            {(!flow || c.each) && (
            <label className="block">
              <span className="mb-1 block text-[13px] font-medium">{t("Valid for")}</span>
              <select value={c.days} disabled={made} onChange={(e) => put({ days: Number(e.target.value) })} className={input}>
                {[...new Set([1, 3, 7, 14, 30, 60, 90, c.days])].sort((a, b) => a - b).map((n) => (
                  <option key={n} value={n}>
                    {t("{n, plural, one {# day} other {# days}}", { n })}
                  </option>
                ))}
              </select>
            </label>
            )}
          </div>
          <p className="text-xs text-muted">
            {made
              ? t("The code {code} is made in your shop, so it stays as it is.", { code })
              : c.each
                ? t("The codes are made in your shop one by one, as the emails go out. Use the “Discount code” block, or put {tag} where the code should show and {end} where its end should.", { tag: "{{coupon}}", end: "{{coupon_expires}}" })
              : flow
                ? t("One code for everyone who reaches this email, each person may use it once. It is made in your shop when you turn the flow on, and has no end date, since the flow keeps sending it. Put {tag} where the code should show.", { tag: "{{coupon}}" })
                : t("One code for everyone, each person may use it once. It is made in your shop when you send or schedule, and is valid from then. Put {tag} where the code should show.", { tag: "{{coupon}}" })}
          </p>
          {shop !== "ok" && <p className="text-[13px] text-stamp">{t(COUPON_SHOP[shop])}</p>}
        </div>
      )}
    </fieldset>
  );
}

const AB_DEFAULT: AbTest = { subjectB: "", previewTextB: "", testPercent: 20, waitHours: 4, metric: "opens" };

/** The A/B test: off, or a second subject (and content, when wanted) and how the winner is picked. */
function AbFields({ value, onChange, track, blocks }: { value: AbTest | null; /** Told how to change the test as it is at that moment: a personal field can be put in long after its box was drawn. */ onChange: (next: (now: AbTest | null) => AbTest | null) => void; track: (set: (v: string) => void) => object; /** The content of A, when it is made of blocks. */ blocks: Block[] | null }) {
  const t = useT();
  const ask = useConfirm();
  const ab = value ?? AB_DEFAULT;
  const put = (p: Partial<AbTest>) => onChange((now) => (now ? { ...now, ...p } : now));
  return (
    <fieldset className="rounded-xl border border-line p-4">
      <label className="flex items-center gap-2 text-[13px] font-medium">
        <input type="checkbox" checked={!!value} onChange={async (e) => {
            const on = e.target.checked;
            if (!on && value?.blocksB && !(await ask(t("Turn the test off and remove the content of version B?"), t("Turn off")))) return;
            onChange(() => (on ? AB_DEFAULT : null));
          }}
          className="accent-blue"
        />
        {t("A/B test")}
      </label>
      {value && (
        <div className="mt-3 space-y-3">
          <label className="block">
            <span className="mb-1 block text-[13px] font-medium">{t("Subject B")}</span>
            <input value={ab.subjectB} onChange={(e) => put({ subjectB: e.target.value })} {...track((v) => put({ subjectB: v }))} className={input} />
          </label>
          <label className="block">
            <span className="mb-1 block text-[13px] font-medium">{t("Preview text B")}</span>
            <input value={ab.previewTextB} onChange={(e) => put({ previewTextB: e.target.value })} {...track((v) => put({ previewTextB: v }))} placeholder={t("Same as A when empty")} className={input} />
          </label>
          {blocks && (
            <label className="flex items-start gap-2 text-[13px]">
              <input
                type="checkbox"
                checked={!!ab.blocksB}
                onChange={async (e) => {
                  const on = e.target.checked;
                  if (!on && !(await ask(t("Remove the content of version B?"), t("Remove")))) return;
                  put({ blocksB: on ? blocks : null });
                }}
                className="mt-0.5 accent-blue"
              />
              <span>
                {t("Test the content too")}
                <span className="block text-xs text-muted">{t("B starts as a copy of A. Switch between the two in the design step.")}</span>
              </span>
            </label>
          )}
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="block">
              <span className="mb-1 block text-[13px] font-medium">{t("Test group")}</span>
              <select value={ab.testPercent} onChange={(e) => put({ testPercent: Number(e.target.value) })} className={input}>
                {[10, 20, 30, 40, 50].map((n) => (
                  <option key={n} value={n}>
                    {t("{n}% of people", { n })}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-[13px] font-medium">{t("Wait")}</span>
              <select value={ab.waitHours} onChange={(e) => put({ waitHours: Number(e.target.value) })} className={input}>
                {[1, 2, 4, 8, 12, 24, 48].map((n) => (
                  <option key={n} value={n}>
                    {t("{n, plural, one {# hour} other {# hours}}", { n })}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-[13px] font-medium">{t("Winner has more")}</span>
              <select value={ab.metric} onChange={(e) => put({ metric: e.target.value as AbTest["metric"] })} className={input}>
                <option value="opens">{t("Opens")}</option>
                <option value="clicks">{t("Clicks")}</option>
              </select>
            </label>
          </div>
          <p className="text-xs text-muted">
            {t("Half the test group gets A, half gets B. After the wait, everyone else gets the winner. Apple Mail opens some emails by itself, so clicks is the surer measure when you have enough of them. A test needs at least 20 people.")}
          </p>
        </div>
      )}
    </fieldset>
  );
}

/** What only the server can see: the address under the email, its size, links that lead nowhere, and the tests sent so far. */
function MoreChecks({ id }: { id: string }) {
  const t = useT();
  const f = useFormat();
  const [view, setView] = useState<CheckView | null>(null);
  const [broken, setBroken] = useState<string[]>([]);
  useEffect(() => {
    let stale = false;
    checkAction(id).then((v) => !stale && setView(v), () => {});
    brokenLinksAction(id).then((v) => !stale && setBroken(v), () => {});
    return () => {
      stale = true;
    };
  }, [id]);
  if (!view) return null;
  const rows = [
    // The preview text has its own row above.
    ...view.findings.filter((x) => x.id !== "preview").map((x) => ({ key: x.id as string, stop: x.level === "stop", text: findingText(t, x) as React.ReactNode })),
    ...broken.map((u) => ({ key: u, stop: false, text: t("This link leads nowhere: {url}", { url: u }) as React.ReactNode })),
  ];
  return (
    <>
      {rows.length > 0 && (
        <ul aria-label={t("Worth a look")} className="mt-3 space-y-3 text-[13px]">
          {rows.map((x) => (
            <li key={x.key} className="flex items-start gap-2.5">
              <span className={`mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full ${x.stop ? "bg-stamp-soft text-stamp" : "bg-wheat-soft text-[#8a5d0c]"}`} aria-hidden>
                <AlertTriangle size={12} />
              </span>
              <p className={`min-w-0 break-words ${x.stop ? "font-semibold text-stamp" : ""}`}>
                {x.text}
                {x.key === "address" && <> <Link href="/settings#brand" className="underline">{t("Open Brand settings")}</Link></>}
              </p>
            </li>
          ))}
        </ul>
      )}
      {view.tests.length > 0 && (
        <details className="mt-3 text-[13px]">
          <summary className="cursor-pointer text-muted">{t("Last test: {when}", { when: f.dateTime(new Date(view.tests[0].at)) })}</summary>
          <ul className="mt-2 space-y-1 text-xs text-muted">
            {view.tests.map((x, i) => (
              <li key={i} className="break-words">
                {f.dateTime(new Date(x.at))}, {x.to}
                {x.variant && `, ${x.variant.toUpperCase()}`}
                {!x.ok && <span className="text-stamp">: {x.error ? t(x.error) : t("Failed")}</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

function CheckRow({ ok, label, value, onChange }: { ok: boolean; label: string; value: React.ReactNode; onChange: () => void }) {
  const t = useT();
  return (
    <li className="flex items-start gap-2.5">
      <span className={`mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full ${ok ? "bg-leaf-soft text-leaf" : "bg-wheat-soft text-[#8a5d0c]"}`} aria-hidden>
        {ok ? <Check size={12} /> : <AlertTriangle size={12} />}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-xs text-muted">{label}</p>
        <p className={`break-words ${ok ? "" : "font-medium text-[#8a5d0c]"}`}>{value}</p>
      </div>
      <button type="button" onClick={onChange} className="shrink-0 text-xs font-medium text-blue hover:underline" aria-label={t("Change {thing}", { thing: lower(t, label) })}>
        {t("Change")}
      </button>
    </li>
  );
}

const primaryButton = "inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue px-3.5 text-[13px] font-semibold text-white hover:bg-[#1b39c4] disabled:opacity-50";
const quietButton = "inline-flex h-9 items-center gap-1.5 rounded-lg border border-line bg-surface px-3.5 text-[13px] font-semibold hover:bg-mist disabled:opacity-50";

const iconButton = "grid h-8 w-8 place-items-center rounded-lg border border-line bg-surface hover:bg-mist disabled:opacity-40";

const pad = (n: number) => String(n).padStart(2, "0");
const localInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** Which version of an A/B test is on screen. */
function SideSwitch({ side, onChange }: { side: "a" | "b"; onChange: (s: "a" | "b") => void }) {
  const t = useT();
  return (
    <div className="inline-flex rounded-lg bg-mist p-0.5" role="radiogroup" aria-label={t("Version")}>
      {(["a", "b"] as const).map((s) => (
        <button key={s} type="button" role="radio" aria-checked={side === s} onClick={() => onChange(s)} className={`rounded-md px-3 py-1 text-xs font-semibold ${side === s ? "bg-surface shadow-sm" : "text-muted"}`}>
          {t("Version {letter}", { letter: s.toUpperCase() })}
        </button>
      ))}
    </div>
  );
}

const HOURS = Array.from({ length: 24 }, (_, h) => h);
/** At which moment each person gets it, and whether the message limit holds. */
function TimingFields({ d, limitHours, onChange }: { d: Draft; limitHours: number | null; onChange: (p: Partial<Draft>) => void }) {
  const t = useT();
  return (
    <fieldset className="space-y-3 border-t border-line pt-4">
      <label className="block">
        <span className="mb-1 block text-[13px] font-medium">{t("Each person gets it")}</span>
        <select value={d.sendTime} onChange={(e) => onChange({ sendTime: e.target.value as SendTime })} className={input}>
          <option value="once">{t("At the same moment")}</option>
          <option value="zone">{t("At an hour where they live")}</option>
          <option value="habit">{t("At the hour they usually open email")}</option>
        </select>
      </label>
      {d.sendTime !== "once" && (
        <label className="block">
          <span className="mb-1 block text-[13px] font-medium">{d.sendTime === "zone" ? t("Hour") : t("Hour, while no opens are known")}</span>
          <select value={d.sendHour} onChange={(e) => onChange({ sendHour: Number(e.target.value) })} className={input}>
            {HOURS.map((h) => (
              <option key={h} value={h}>
                {pad(h)}:00
              </option>
            ))}
          </select>
          <span className="mt-1 block text-xs text-muted">
            {t("Each person's turn is the first time that hour comes round after the start, so everyone has it within a day. Where someone lives comes from your site's script and forms; without it, your own time zone counts.")}
          </span>
        </label>
      )}
      {d.abTest && d.sendTime !== "once" && <p className="text-[13px] text-stamp">{t("An A/B test needs everyone at the same moment. Turn the test off, or choose that.")}</p>}
      {limitHours !== null && (
        <label className="flex items-start gap-2 text-[13px]">
          <input type="checkbox" checked={d.ignoreLimit} onChange={(e) => onChange({ ignoreLimit: e.target.checked })} className="mt-0.5 accent-blue" />
          <span>{t("Also send to people who had another email within {hours, plural, =1 {an hour} other {# hours}}", { hours: limitHours })}</span>
        </label>
      )}
    </fieldset>
  );
}

/** A share of people who get nothing, so the report can show what the campaign really added. */
function HoldoutField({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  const t = useT();
  return (
    <label className="block border-t border-line pt-4">
      <span className="mb-1 block text-[13px] font-medium">{t("Hold back")}</span>
      <select value={value} onChange={(e) => onChange(Number(e.target.value))} className={input}>
        {[...new Set([...HOLDOUT_CHOICES, value])].sort((a, b) => a - b).map((p) => (
          <option key={p} value={p}>
            {p ? t("{p}% of people, picked at random", { p }) : t("Nobody")}
          </option>
        ))}
      </select>
      <span className="mt-1 block text-xs text-muted">{t("They get nothing. The report then compares what both groups spent, which shows what this campaign really added.")}</span>
    </label>
  );
}

type SendPanelProps = { id: string; save: () => Promise<string | null>; problem: string | null; timing: React.ReactNode; limitHours: number | null; /** Percent of people who get nothing. */ holdout: number };
function SendPanel(props: SendPanelProps) {
  const t = useT();
  return useCan("send") ? <SendPanelInner {...props} /> : <p className="text-[13px] text-muted">{t(SEND_ONLY)} {t("Your draft is saved; they can send it from here.")}</p>;
}

function SendPanelInner({ id, save, problem, timing, limitHours, holdout }: SendPanelProps) {
  const t = useT();
  const router = useRouter();
  const [info, setInfo] = useState<{ recipients: number; from: string | null; address: boolean; text?: boolean; limited?: number; quiet?: number } | null>(null);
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

  const matched = info?.recipients ?? 0;
  const held = heldOf(matched, holdout);
  const n = matched - held;
  const noAddress = !!info?.from && !info.address;
  const blocked = !info ? null : !info.from ? (info.text ? t("Connect Twilio with a sender number in Settings first.") : t("Connect a mail provider in Settings first.")) : !info.address ? t("Add your business name and postal address: campaigns are not sent without them.") : n === 0 ? t("Nobody matches. Choose who gets this campaign.") : problem;

  return (
    <section aria-label={t("Send")} className="space-y-4 rounded-2xl border border-line bg-surface p-5">
      <h2 className="font-display text-base font-semibold">{t("Send")}</h2>
      {!info ? (
        <p className="text-[13px] text-muted">{t("Counting recipients")}</p>
      ) : (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 rounded-xl bg-mist p-4 text-[13px]">
          <dt className="text-muted">{t("To")}</dt>
          <dd className="num font-semibold">
            {t("{n, plural, one {# person} other {# people}}", { n })}
            {held > 0 && <span className="block font-normal text-muted">{t("{n, plural, other {# more are held back to compare with}}", { n: held })}</span>}
            {!!info.quiet && <span className="block font-normal text-muted">{t("{n, plural, one {# more person is} other {# more people are}} left out because they stopped reading", { n: info.quiet })}</span>}
            {limitHours !== null && !!info.limited && <span className="block font-normal text-muted">{t("{n, plural, other {# of them had another email lately and would be skipped}}", { n: info.limited })}</span>}
          </dd>
          <dt className="text-muted">{t("From")}</dt>
          <dd className="truncate font-medium">{info.from ?? (info.text ? t("No sender number") : t("No mail provider connected"))}</dd>
        </dl>
      )}

      <fieldset className="space-y-2">
        <legend className="sr-only">{t("When")}</legend>
        {(["now", "later"] as const).map((k) => (
          <label key={k} className="flex items-center gap-2 text-[13px] font-medium">
            <input type="radio" name="when" checked={when === k} onChange={() => setWhen(k)} className="accent-blue" />
            {k === "now" ? t("Send now") : t("Schedule")}
          </label>
        ))}
        {when === "later" && (
          <label className="block pl-6">
            <span className="sr-only">{t("Date and time")}</span>
            <input type="datetime-local" value={at} min={localInput(new Date())} onChange={(e) => setAt(e.target.value)} className={input} />
            <span className="mt-1 block text-xs text-muted">{t("Your time zone: {zone}. Anyone who subscribes before then is included.", { zone })}</span>
          </label>
        )}
      </fieldset>

      {timing}

      {(error ?? blocked) && (
        <p role="alert" className="text-[13px] text-stamp">
          {t((error ?? blocked)!)}
          {!error && noAddress && <> <Link href="/settings#brand" className="underline">{t("Open Brand settings")}</Link></>}
        </p>
      )}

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
        {pending ? t("Starting") : when === "later" ? t("Schedule for {n, plural, one {# person} other {# people}}", { n }) : t("Send to {n, plural, one {# person} other {# people}}", { n })}
      </button>
    </section>
  );
}

function AudienceCount({ filter, inline, topicId = null, channel = "email", resendOf = null }: { filter: Filter | null; inline?: boolean; topicId?: string | null; channel?: string; resendOf?: string | null }) {
  const t = useT();
  const [n, setN] = useState<number | null>(null);
  const key = JSON.stringify({ filter, topicId, channel, resendOf });
  useEffect(() => {
    let stale = false;
    const a = JSON.parse(key);
    previewCount(a.filter, { topicId: a.topicId, channel: a.channel, resendOf: a.resendOf }).then((v) => !stale && setN(v), () => !stale && setN(null));
    return () => {
      stale = true;
    };
  }, [key]);
  const words = n === null ? t("Counting") : t.rich("{n, plural, one {<b>#</b> person will get this} other {<b>#</b> people will get this}}", { n, b: (c) => <span className="font-semibold text-ink">{c}</span> });
  if (inline) return <span className="num text-muted">{words}</span>;
  return <p className="num mt-2 text-[13px] text-muted">{words}</p>;
}

function FieldMenu({ fields, onPick }: { fields: string[]; onPick: (tag: string) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const options = fieldOptions(t, fields);
  return (
    <div className="relative">
      <button
        // Keep focus in the text box, so the tag goes where the cursor was.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 text-[13px] font-medium hover:bg-mist"
      >
        <Braces size={14} /> {t("Insert personal field")}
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
