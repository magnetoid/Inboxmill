"use client";

import { useEffect, useRef } from "react";
import { useDraggable, useDroppable } from "@dnd-kit/core";
import { ArrowDown, ArrowUp, Copy, GripVertical, Plus, SlidersHorizontal, Trash2 } from "lucide-react";
import type { Block } from "@/lib/email/blocks";
import { columnWidth, INSIDE, shares } from "@/lib/email/sizes";
import { FONTS } from "@/lib/email/theme";
import { useT } from "@/components/i18n";
import { m } from "@/lib/i18n/translate";
import { blockMeta, missing } from "./blank";
import { useBuilder } from "./builder";
import { Choices } from "./choices";
import { frameOf, Look, tracks } from "./look";
import { clicked } from "./rich-text";
import type { Way } from "./step";

/** What the two arrows of a block do from where it stands. */
const UP: Record<Way, string> = { past: m("Move up"), in: m("Move into the columns above"), over: m("Move to the previous column"), out: m("Move out, above the columns") };
const DOWN: Record<Way, string> = { past: m("Move down"), in: m("Move into the columns below"), over: m("Move to the next column"), out: m("Move out, below the columns") };

/** The email itself: written, dragged and added to in place. */
export function Canvas() {
  const t = useT();
  const { blocks, theme, brand, page, select, files, busy, error, dragging } = useBuilder();
  return (
    <div data-builder>
      {busy && <p role="status" className="mb-2 text-[13px] text-muted">{t("Adding the picture")}</p>}
      {error && <p role="alert" className="mb-2 text-[13px] text-stamp">{error}</p>}
      {/* A layer of its own, so nothing in the email lies over a dialog. */}
      <div data-dragging={dragging || undefined} className="email-canvas isolate rounded-xl border border-line p-4" style={{ background: theme.background, fontFamily: FONTS[theme.font] }} onClick={() => select(null)} onDragOver={files.over} onDragLeave={files.leave} onDrop={files.drop}>
        <div className="mx-auto max-w-[600px]" style={{ background: theme.surface, borderRadius: theme.corners === "square" ? 0 : 12, padding: 24 }}>
          {brand.logo && <img src={brand.logo} alt="" className="mx-auto mb-6 h-12 max-w-full" />}
          <Place id="root" list={blocks} width={INSIDE} className="min-h-24" empty={<p className="pt-6 text-center font-sans text-[13px] text-muted">{t("Drag a block here to start.")}</p>} />
        </div>
        {brand.footer && <p className="mx-auto mt-4 max-w-[600px] whitespace-pre-line text-center text-xs text-[#6b7689]">{brand.footer}</p>}
        {!page && <p className="mt-3 text-center text-xs text-[#6b7689]">{t("The unsubscribe link goes here by itself.")}</p>}
      </div>
    </div>
  );
}

/** A list of blocks: the email, or one column. */
function Place({ id, list, width, className, empty }: { id: string; list: Block[]; width: number; className: string; empty: React.ReactNode }) {
  const { drop } = useBuilder();
  const { setNodeRef } = useDroppable({ id: `in:${id}` });
  const active = drop?.place === id && !drop.line && !drop.fill;
  return (
    <div ref={setNodeRef} data-place={id} className={`${className} ${active ? "bg-blue-soft" : ""}`}>
      {list.length === 0 && empty}
      <AddHere place={id} index={0} always={!list.length} />
      {list.flatMap((b, i) => [<CanvasBlock key={b.id} b={b} width={width} />, <AddHere key={`add-${b.id}`} place={id} index={i + 1} />])}
    </div>
  );
}

/** The "+" between two blocks, with the list of what can stand there. */
function AddHere({ place, index, always = false }: { place: string; index: number; always?: boolean }) {
  const t = useT();
  const { adding, setAdding, add } = useBuilder();
  const open = adding?.place === place && adding.index === index;
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    box.current?.querySelector<HTMLElement>("[data-choices] button")?.focus({ preventScroll: true });
    box.current?.querySelector("[data-choices]")?.scrollIntoView({ block: "nearest" });
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setAdding(null);
    window.addEventListener("pointerdown", away);
    return () => window.removeEventListener("pointerdown", away);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  return (
    <div ref={box} className={`add-here ${always ? "h-12" : "h-0"}`} data-open={open || undefined} data-always={always || undefined} onClick={(e) => e.stopPropagation()}>
      <button type="button" aria-label={t("Add a block here")} title={t("Add a block here")} aria-expanded={open} onClick={() => setAdding(open ? null : { place, index })}>
        <Plus size={14} strokeWidth={2.5} />
      </button>
      {open && (
        <div data-choices className="absolute left-1/2 top-full mt-4 max-h-[60vh] w-[300px] max-w-[85vw] overflow-y-auto -translate-x-1/2 rounded-xl border border-line bg-white p-3 text-ink shadow-xl">
          <Choices onPick={(k) => add(k, { place, index })} />
        </div>
      )}
    </div>
  );
}

function CanvasBlock({ b, width }: { b: Block; width: number }) {
  const t = useT();
  const { theme, selected: chosen, select, drop, change, remove, copy, step, sheet, openSheet, choosePicture, track, trackBlock } = useBuilder();
  const selected = chosen === b.id;
  const label = t(blockMeta[b.type][0]);
  const lower = t.locale === "de" ? label : label.toLowerCase();
  const drag = useDraggable({ id: b.id });
  const target = useDroppable({ id: `at:${b.id}`, disabled: drag.isDragging });
  const line = drop?.line?.id === b.id ? (drop.line.after ? "after" : "before") : null;
  const up = selected ? step(b.id, -1) : null;
  const down = selected ? step(b.id, 1) : null;
  const upLabel = t(UP[up?.way ?? "past"]);
  const downLabel = t(DOWN[down?.way ?? "past"]);
  const tool = "grid h-7 w-7 place-items-center rounded-md text-ink hover:bg-mist disabled:opacity-30";
  const wrong = b.type === "columns" ? null : missing(b);
  return (
    <div
      ref={target.setNodeRef}
      data-block={b.type}
      data-block-id={b.id}
      data-chosen={selected || undefined}
      onClick={(e) => {
        e.stopPropagation();
        Object.assign(clicked, { x: e.clientX, y: e.clientY - e.currentTarget.getBoundingClientRect().top, at: Date.now() });
        select(b.id);
      }}
      className={`relative rounded-md py-1 ${drag.isDragging ? "opacity-40" : ""} ${selected || drop?.fill === b.id ? "outline outline-2 outline-blue" : "hover:outline hover:outline-1 hover:outline-blue/50"}`}
    >
      {line && <span className={`absolute inset-x-0 z-10 h-1 rounded-full bg-blue ${line === "before" ? "-top-0.5" : "-bottom-0.5"}`} />}
      {!selected && <button type="button" aria-label={t("Edit {block} block", { block: lower })} onFocus={() => select(b.id)} className="sr-only" />}
      {/* Reached only by the drag handle when not selected, so nothing covers the content. */}
      <button type="button" ref={drag.setNodeRef} {...drag.listeners} aria-label={t("Drag {block} block", { block: lower })} tabIndex={-1} className={`drag-handle absolute -left-6 top-1 grid h-6 w-5 cursor-grab touch-none place-items-center rounded text-muted hover:bg-mist ${selected ? "" : "opacity-40"}`}>
        <GripVertical size={14} />
      </button>
      {selected && (
        <div data-tools className="email-tools email-tools-above absolute -top-9 right-0 z-10 flex rounded-lg border border-line bg-white p-0.5 font-sans shadow-sm" onClick={(e) => e.stopPropagation()}>
          <button type="button" data-step="up" aria-label={upLabel} title={upLabel} aria-keyshortcuts="Alt+ArrowUp" disabled={!up} onClick={up?.go} className={tool}><ArrowUp size={14} /></button>
          <button type="button" data-step="down" aria-label={downLabel} title={downLabel} aria-keyshortcuts="Alt+ArrowDown" disabled={!down} onClick={down?.go} className={tool}><ArrowDown size={14} /></button>
          <button type="button" aria-label={t("Copy block")} title={t("Copy block")} aria-keyshortcuts="Control+D Meta+D" onClick={() => copy(b.id)} className={tool}><Copy size={14} /></button>
          <button type="button" aria-label={t("Delete block")} title={t("Delete block")} aria-keyshortcuts="Delete" onClick={() => remove(b.id)} className={tool}><Trash2 size={14} /></button>
        </div>
      )}
      {/* On a narrow screen the settings stand below the whole email. In here, so that the Tab key comes to it straight from the block. */}
      {selected && !sheet && (
        <div data-edit-bar className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-white px-4 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3 font-sans text-ink shadow-[0_-4px_16px_rgba(20,33,61,0.08)] md:left-[232px] lg:hidden" onClick={(e) => e.stopPropagation()}>
          <button type="button" onClick={openSheet} className="mx-auto flex h-11 w-full max-w-sm items-center justify-center gap-2 rounded-lg bg-blue text-sm font-semibold text-white hover:bg-[#1b39c4]">
            <SlidersHorizontal size={16} /> {t("Edit this block")}
          </button>
        </div>
      )}
      {b.type === "columns" ? (
        <div className="grid gap-6" style={{ gridTemplateColumns: tracks(b), ...frameOf(b, theme) }}>
          {b.columns.map((c, i) => (
            <Place key={i} id={`${b.id}:${i}`} list={c} width={columnWidth(INSIDE, shares(b)[i])} className={`min-h-16 rounded-md ${selected || !c.length ? "outline-dashed outline-1 outline-line" : ""}`} empty={<p className="px-3 pt-3 text-center font-sans text-xs text-muted">{t("Drop a block here")}</p>} />
          ))}
        </div>
      ) : (
        <Look b={b} t={theme} width={width} editing={selected} onChange={change} track={track} trackBlock={trackBlock} onPicture={() => choosePicture(b.id)} />
      )}
      {b.showTo && <p className="mt-1 px-1 font-sans text-xs text-blue">{t("Only for: {name}", { name: b.showTo.name })}</p>}
      {wrong && !(b.type === "image" && !b.src) && <p className="mt-1 px-1 font-sans text-xs text-stamp">{t(wrong)}</p>}
    </div>
  );
}
