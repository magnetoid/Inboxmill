"use client";

import { stars } from "@/lib/reviews/types";
import { SAMPLE_COUPON } from "@/lib/email/merge";
import { m } from "@/lib/i18n/translate";
import { SAMPLE_ORDER } from "@/lib/email/order";
import { useRef, useState } from "react";
import { DndContext, DragOverlay, PointerSensor, pointerWithin, useDraggable, useDroppable, useSensor, useSensors, type CollisionDetection, type DragEndEvent, type DragMoveEvent } from "@dnd-kit/core";
import { ArrowDown, ArrowUp, Bookmark, Copy, GripVertical, Image as ImageIcon, Trash2 } from "lucide-react";
import { SHOP_BLOCKS, type Block } from "@/lib/email/blocks";
import { SOCIAL_NAMES } from "@/lib/email/social-names";
import { FONTS, type Brand, type Theme } from "@/lib/email/theme";
import { copyBlock, findBlock, insertBlock, moveBlock, removeBlock, replaceBlock } from "@/lib/email/tree";
import { blank, blockMeta, putIn, missing, newId, SOURCES } from "./blank";
import { RichText, textToHtml } from "./rich-text";
import { Chipped } from "./chipped";
import { fitsHere, usePageForms } from "./page-context";
import { answersOf } from "@/lib/surveys/types";
import { useT } from "@/components/i18n";

type Drop = { place: string; index: number; line: { id: string; after: boolean } | null };
export type Track = (insert: (tag: string) => void) => void;
export type TrackBlock = (id: string, add: (b: Block, tag: string) => Block) => void;

const PAD = { s: 8, m: 16, l: 32 };

export function Canvas({ blocks, theme, brand, selected, onSelect, onChange, track, trackBlock, onSaved, shop = true }: { shop?: boolean; blocks: Block[]; theme: Theme; brand: Brand; selected: string | null; onSelect: (id: string | null) => void; onChange: (blocks: Block[]) => void; track: Track; trackBlock: TrackBlock; /** Opens the list of saved blocks. */ onSaved: () => void }) {
  const t = useT();
  const page = !!usePageForms();
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const [dragging, setDragging] = useState<Block["type"] | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);

  // The innermost thing under the pointer wins.
  const detect: CollisionDetection = (args) => {
    pointer.current = args.pointerCoordinates;
    return pointerWithin(args).sort((a, b) => {
      const area = (id: string | number) => {
        const r = args.droppableRects.get(id);
        return r ? r.width * r.height : Infinity;
      };
      return area(a.id) - area(b.id) || (String(a.id).startsWith("at:") ? -1 : 1);
    });
  };
  const where = (e: DragMoveEvent | DragEndEvent): Drop | null => {
    const id = e.over && String(e.over.id);
    if (!id) return null;
    if (id.startsWith("at:")) {
      const hit = findBlock(blocks, id.slice(3));
      if (!hit) return null;
      const after = (pointer.current?.y ?? 0) > e.over!.rect.top + e.over!.rect.height / 2;
      return { place: hit.place, index: hit.index + (after ? 1 : 0), line: { id: hit.block.id, after } };
    }
    const place = id.slice(3);
    const [cid, n] = place.split(":");
    const c = place === "root" ? null : findBlock(blocks, cid)?.block;
    return { place, index: place === "root" ? blocks.length : c?.type === "columns" ? (c.columns[Number(n)]?.length ?? 0) : 0, line: null };
  };
  const add = (type: Block["type"], place = "root", index = blocks.length) => {
    const b = blank[type](t);
    const next = insertBlock(blocks, b, place, index);
    if (next === blocks) return;
    onChange(next);
    onSelect(b.id);
  };

  const node = (b: Block, inColumn = false) => {
    const at = findBlock(blocks, b.id)!;
    return (
      <CanvasBlock
        key={b.id}
        b={b}
        selected={selected === b.id}
        line={drop?.line?.id === b.id ? (drop.line.after ? "after" : "before") : null}
        onSelect={() => onSelect(b.id)}
        onUp={at.index > 0 ? () => onChange(moveBlock(blocks, b.id, at.place, at.index - 1)) : undefined}
        onDown={at.index < at.count - 1 ? () => onChange(moveBlock(blocks, b.id, at.place, at.index + 2)) : undefined}
        onCopy={() => {
          const c = copyBlock(b, newId);
          onChange(insertBlock(blocks, c, at.place, at.index + 1));
          onSelect(c.id);
        }}
        onDelete={() => {
          onChange(removeBlock(blocks, b.id));
          onSelect(null);
        }}
      >
        {b.type === "columns" ? (
          <div className="grid gap-3" style={{ gridTemplateColumns: `repeat(${b.columns.length}, minmax(0, 1fr))` }}>
            {b.columns.map((c, i) => (
              <Place key={i} id={`${b.id}:${i}`} active={drop?.place === `${b.id}:${i}` && !drop.line} className="min-h-16 rounded-md outline-dashed outline-1 outline-line">
                {c.length ? c.map((x) => node(x, true)) : <p className="p-3 text-center text-xs text-muted">{t("Drop a block here")}</p>}
              </Place>
            ))}
          </div>
        ) : (
          <Look b={b} t={theme} small={inColumn} editing={selected === b.id} onChange={(n) => onChange(replaceBlock(blocks, n))} track={track} trackBlock={trackBlock} />
        )}
      </CanvasBlock>
    );
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={detect}
      onDragStart={(e) => {
        const id = String(e.active.id);
        setDragging(id.startsWith("new:") ? (id.slice(4) as Block["type"]) : (findBlock(blocks, id)?.block.type ?? null));
      }}
      onDragMove={(e) => setDrop(where(e))}
      onDragCancel={() => (setDragging(null), setDrop(null))}
      onDragEnd={(e) => {
        const to = where(e);
        const id = String(e.active.id);
        setDragging(null);
        setDrop(null);
        if (!to) return;
        if (id.startsWith("new:")) add(id.slice(4) as Block["type"], to.place, to.index);
        else onChange(moveBlock(blocks, id, to.place, to.index));
      }}
    >
      <div className="mb-3 rounded-xl border border-line bg-surface p-3">
        <p className="mb-2 text-xs font-medium text-muted">{t("Add a block")}</p>
        <div className="flex flex-wrap gap-1.5">
          {(Object.keys(blank) as Block["type"][]).filter((k) => fitsHere(k, page) && (shop || !SHOP_BLOCKS.includes(k))).map((k) => (
            <PaletteItem key={k} type={k} onClick={() => add(k)} />
          ))}
          {!page && (
            <button type="button" onClick={onSaved} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-dashed border-line bg-surface px-2.5 text-[13px] font-medium hover:border-blue hover:text-blue">
              <Bookmark size={14} /> {t("Saved blocks")}
            </button>
          )}
        </div>
        <p className="mt-2 text-xs text-muted">{page ? t("Drag one into the page, or click to add it at the end.") : t("Drag one into the email, or click to add it at the end.")}</p>
      </div>
      <div className="rounded-xl border border-line p-4" style={{ background: theme.background, fontFamily: FONTS[theme.font] }} onClick={() => onSelect(null)}>
        <div className="mx-auto max-w-[600px]" style={{ background: theme.surface, borderRadius: theme.corners === "square" ? 0 : 12, padding: 24 }}>
          {brand.logo && <img src={brand.logo} alt="" className="mx-auto mb-6 h-12 max-w-full" />}
          <Place id="root" active={drop?.place === "root" && !drop.line} className="min-h-24">
            {blocks.length ? blocks.map((b) => node(b)) : <p className="py-8 text-center text-[13px] text-muted">{t("Drag a block here to start.")}</p>}
          </Place>
        </div>
        {brand.footer && <p className="mx-auto mt-4 max-w-[600px] whitespace-pre-line text-center text-xs text-[#6b7689]">{brand.footer}</p>}
        {!page && <p className="mt-3 text-center text-xs text-[#6b7689]">{t("The unsubscribe link goes here by itself.")}</p>}
      </div>
      <DragOverlay dropAnimation={null}>{dragging && <span className="inline-flex h-8 items-center rounded-lg border border-blue bg-surface px-3 text-[13px] font-medium text-blue shadow-lg">{t(blockMeta[dragging][0])}</span>}</DragOverlay>
    </DndContext>
  );
}

function PaletteItem({ type, onClick }: { type: Block["type"]; onClick: () => void }) {
  const t = useT();
  const [label, Icon] = blockMeta[type];
  const { setNodeRef, listeners } = useDraggable({ id: `new:${type}` });
  return (
    <button ref={setNodeRef} {...listeners} onClick={onClick} className="inline-flex h-8 touch-none items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 text-[13px] font-medium hover:border-blue hover:text-blue">
      <Icon size={14} /> {t(label)}
    </button>
  );
}

function Place({ id, active, className, children }: { id: string; active: boolean; className: string; children: React.ReactNode }) {
  const { setNodeRef } = useDroppable({ id: `in:${id}` });
  return (
    <div ref={setNodeRef} className={`${className} ${active ? "bg-blue-soft" : ""}`}>
      {children}
    </div>
  );
}

function CanvasBlock({ b, selected, line, onSelect, onUp, onDown, onCopy, onDelete, children }: { b: Block; selected: boolean; line: "before" | "after" | null; onSelect: () => void; onUp?: () => void; onDown?: () => void; onCopy: () => void; onDelete: () => void; children: React.ReactNode }) {
  const t = useT();
  const label = t(blockMeta[b.type][0]);
  const lower = t.locale === "de" ? label : label.toLowerCase();
  const drag = useDraggable({ id: b.id });
  const target = useDroppable({ id: `at:${b.id}`, disabled: drag.isDragging });
  const tool = "grid h-7 w-7 place-items-center rounded-md text-ink hover:bg-mist disabled:opacity-30";
  return (
    <div
      ref={target.setNodeRef}
      data-block={b.type}
      onClick={(e) => {
        e.stopPropagation();
        onSelect();
      }}
      className={`relative rounded-md py-1 ${drag.isDragging ? "opacity-40" : ""} ${selected ? "outline outline-2 outline-blue" : "hover:outline hover:outline-1 hover:outline-blue/50"}`}
    >
      {line && <span className={`absolute inset-x-0 z-10 h-0.5 bg-blue ${line === "before" ? "-top-px" : "-bottom-px"}`} />}
      {!selected && <button aria-label={t("Edit {block} block", { block: lower })} onFocus={onSelect} className="sr-only" />}
      {/* Reached only by the drag handle when not selected, so nothing covers the content. */}
      <button ref={drag.setNodeRef} {...drag.listeners} aria-label={t("Drag {block} block", { block: lower })} tabIndex={-1} className={`absolute -left-6 top-1 grid h-6 w-5 cursor-grab touch-none place-items-center rounded text-muted hover:bg-mist ${selected ? "" : "opacity-40"}`}>
        <GripVertical size={14} />
      </button>
      {selected && (
        <div className="absolute -top-9 right-0 z-10 flex rounded-lg border border-line bg-white p-0.5 font-sans shadow-sm" onClick={(e) => e.stopPropagation()}>
          <button aria-label={t("Move up")} disabled={!onUp} onClick={onUp} className={tool}><ArrowUp size={14} /></button>
          <button aria-label={t("Move down")} disabled={!onDown} onClick={onDown} className={tool}><ArrowDown size={14} /></button>
          <button aria-label={t("Copy block")} onClick={onCopy} className={tool}><Copy size={14} /></button>
          <button aria-label={t("Delete block")} onClick={onDelete} className={tool}><Trash2 size={14} /></button>
        </div>
      )}
      {children}
      {b.showTo && <p className="mt-1 px-1 font-sans text-xs text-blue">{t("Only for: {name}", { name: b.showTo.name })}</p>}
      {missing(b) && b.type !== "columns" && <p className="mt-1 px-1 font-sans text-xs text-stamp">{t(missing(b)!)}</p>}
    </div>
  );
}

/** The time left as the picture would show it now. */
function left(b: Extract<Block, { type: "countdown" }>): [string, string][] {
  const ms = b.ends === "date" ? (b.at ? new Date(b.at).getTime() - Date.now() : 0) : b.ends === "hours" ? b.hours * 3600_000 : 3 * 86_400_000;
  const s = Math.max(0, Math.floor(ms / 1000));
  const two = (n: number) => String(Math.min(99, n)).padStart(2, "0");
  return [
    [two(Math.floor(s / 86400)), m("days")],
    [two(Math.floor(s / 3600) % 24), m("hours")],
    [two(Math.floor(s / 60) % 60), m("minutes")],
    [two(s % 60), m("seconds")],
  ];
}

/** A block as the email shows it. The exact email is in the preview. */
function Look({ b, t: theme, small, editing, onChange, track, trackBlock }: { b: Exclude<Block, { type: "columns" }>; t: Theme; small: boolean; editing: boolean; onChange: (b: Block) => void; track: Track; trackBlock: TrackBlock }) {
  const t = useT();
  const forms = usePageForms();
  const color = b.style?.color ?? theme.ink;
  const r = theme.corners === "square" ? 0 : 8;
  const background = b.type === "button" ? undefined : b.style?.background;
  const pad = b.style?.pad ? PAD[b.style.pad] : background ? 16 : 0;
  const centre = b.style?.align ?? "center";
  const pill = (label: React.ReactNode, bg: string, fg: string) => <span style={{ display: "inline-block", background: bg, color: fg, borderRadius: r, padding: "12px 22px", fontSize: 16, fontWeight: 600 }}>{label}</span>;
  const empty = (words: string) => (
    <span className="grid h-32 place-items-center rounded-md bg-mist text-[13px] text-muted">
      <span className="flex items-center gap-2"><ImageIcon size={16} /> {words}</span>
    </span>
  );
  const view = () => {
    switch (b.type) {
      case "heading": {
        const look = { color, fontSize: small ? 20 : 26, lineHeight: 1.23, fontWeight: 700, textAlign: b.align, width: "100%", marginBottom: 16, background: "transparent" } as const;
        return editing ? (
          <input
            aria-label={t("Heading")}
            autoFocus={!b.text}
            value={b.text}
            maxLength={300}
            placeholder={t("Heading")}
            style={look}
            className="outline-none"
            onChange={(e) => onChange({ ...b, text: e.target.value })}
            onFocus={(e) => {
              const el = e.currentTarget;
              trackBlock(b.id, (x, tag) => (x.type === "heading" ? { ...x, text: putIn(el, x.text, tag) } : x));
            }}
          />
        ) : (
          <div style={look}>{b.text ? <Chipped text={b.text} /> : <span className="opacity-40">{t("Heading")}</span>}</div>
        );
      }
      case "text": {
        const html = b.html ?? textToHtml(b.text);
        const bare = !html.replace(/<[^>]+>/g, "").trim();
        return (
          <div style={{ color, fontSize: 16, lineHeight: "26px", textAlign: b.style?.align, "--rich-link": theme.accent } as React.CSSProperties}>
            {editing ? <RichText html={html} onChange={(h, words) => onChange({ ...b, text: words.slice(0, 20_000), html: h })} onActive={track} /> : bare ? <p className="opacity-40">{t("Text")}</p> : <RichText.View html={html} />}
          </div>
        );
      }
      case "image":
        return b.src ? <img src={b.src} alt={b.alt} style={{ width: `${b.width ?? 100}%`, borderRadius: r, display: "block", marginLeft: b.style?.align === "left" ? 0 : "auto", marginRight: b.style?.align === "right" ? 0 : "auto" }} /> : empty(t("Choose a picture"));
      case "button":
        return <div style={{ textAlign: centre }}>{pill(b.label ? <Chipped text={b.label} /> : t("Button"), b.style?.background ?? theme.accent, b.style?.color ?? "#ffffff")}</div>;
      case "divider":
        return <hr style={{ borderColor: b.style?.color ?? "#e2e7ee", margin: "24px 0" }} />;
      case "spacer":
        return <div style={{ height: { s: 12, m: 24, l: 48 }[b.size] }} />;
      case "product":
        return (
          <div style={{ textAlign: centre, color }}>
            {b.image ? <img src={b.image} alt="" className="mx-auto mb-3 max-w-[min(100%,320px)]" style={{ borderRadius: r }} /> : empty(t("Choose a product"))}
            <p className="mt-2 font-semibold">{b.name || t("Product")}</p>
            {b.price && <p className="mb-3">{b.price}</p>}
            {b.label && pill(b.label, theme.accent, "#ffffff")}
          </div>
        );
      case "products":
        return (
          <div className="rounded-md border border-dashed border-line p-3 font-sans">
            <p className="text-center text-[13px] font-semibold text-ink">{t(SOURCES[b.source][0])}</p>
            <p className="mb-3 text-center text-xs text-muted">{t("Chosen for each person when the email goes out. See the preview for an example.")}</p>
            <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${small || b.source === "subject" ? 1 : b.perRow}, minmax(0, 1fr))` }}>
              {Array.from({ length: b.source === "subject" ? 1 : b.max }, (_, i) => (
                <div key={i} className="grid h-16 place-items-center rounded-md bg-mist text-muted">
                  <ImageIcon size={16} />
                </div>
              ))}
            </div>
          </div>
        );
      case "order":
        return (
          <div className="rounded-md border border-dashed border-line p-3 font-sans">
            <p className="text-center text-[13px] font-semibold text-ink">{t("Their order")}</p>
            <p className="mb-3 text-center text-xs text-muted">{t("Filled in for each person when the email goes out. See the preview for an example.")}</p>
            {SAMPLE_ORDER.lines.map((l) => (
              <p key={l.name} className="flex items-center gap-3 border-b border-line py-2 text-[13px] text-muted">
                {b.pictures && <ImageIcon size={16} />} <span className="flex-1">{`${l.quantity} × ${l.name}`}</span> {l.price}
              </p>
            ))}
          </div>
        );
      case "ask_review":
        return (
          <div className="rounded-md border border-dashed border-line p-3 font-sans">
            <p className="text-center text-[13px] font-semibold text-ink">{t("Ask for a review")}</p>
            <p className="mb-3 text-center text-xs text-muted">{t("Filled in for each person when the email goes out. See the preview for an example.")}</p>
            {SAMPLE_ORDER.toReview.map((l) => (
              <p key={l.name} className="flex items-center gap-3 border-b border-line py-2 text-[13px] text-muted">
                {b.pictures && <ImageIcon size={16} />} <span className="flex-1">{l.name}</span> <span aria-hidden className="text-[18px] text-[#e8a317]">{stars(5)}</span>
              </p>
            ))}
          </div>
        );
      case "survey":
        return (
          <div className="font-sans" style={{ textAlign: centre, color }}>
            <p className="mb-2 text-[18px] font-semibold leading-6">{b.question || t("Your question")}</p>
            {b.kind === "stars" ? (
              <span aria-hidden className="text-[28px] tracking-[6px] text-[#e8a317]">{stars(5)}</span>
            ) : b.kind === "nps" ? (
              <span aria-hidden className="grid grid-cols-11 gap-0.5 text-[13px] font-semibold text-white">
                {answersOf(b).map((a) => <span key={a.n} className="py-2 text-center" style={{ background: theme.accent, borderRadius: r ? 4 : 0 }}>{a.label}</span>)}
              </span>
            ) : (
              <span className="mx-auto flex max-w-[360px] flex-col gap-2">
                {b.options.map((o, i) => <span key={i} className="px-4 py-2 text-center font-semibold" style={{ border: `1px solid ${theme.accent}`, borderRadius: r, color: theme.accent }}>{o || t("An answer")}</span>)}
              </span>
            )}
          </div>
        );
      case "form":
        return (
          <div className="rounded-md border border-dashed border-line p-5 text-center font-sans">
            <p className="text-[13px] font-semibold text-ink">{forms?.find((f) => f.id === b.form)?.name ?? t("Signup form")}</p>
            <p className="mt-1 text-xs text-muted">{t("The form stands here, as you made it under Forms.")}</p>
          </div>
        );
      case "reviews":
        return (
          <div className="rounded-md border border-dashed border-line p-3 font-sans">
            <p className="text-center text-[13px] font-semibold text-ink">{t("Reviews")}</p>
            <p className="text-center text-xs text-muted">{b.reviews.length ? t("{n, plural, one {# review} other {# reviews}}. See the preview for how they look.", { n: b.reviews.length }) : t("Choose the reviews to show.")}</p>
          </div>
        );
      case "coupon":
        return (
          <div style={{ textAlign: centre, color, border: `2px dashed ${color}`, borderRadius: r, padding: "18px 16px" }}>
            {b.text && <p className="mb-1.5 text-[15px]"><Chipped text={b.text} /></p>}
            <p className="text-[24px] font-bold leading-8 tracking-wider" style={{ fontFamily: FONTS.mono }}>{SAMPLE_COUPON}</p>
          </div>
        );
      case "countdown":
        return (
          <div className="flex gap-2" style={{ color, justifyContent: { left: "flex-start", center: "center", right: "flex-end" }[centre] }}>
            {left(b).map(([n, name]) => (
              <span key={name} className="num w-16 text-center">
                <span className="block text-[28px] font-bold leading-9">{n}</span>
                <span className="block text-xs opacity-70">{t(name)}</span>
              </span>
            ))}
          </div>
        );
      case "posts":
        return (
          <div className="rounded-md border border-dashed border-line p-3 font-sans">
            <p className="text-center text-[13px] font-semibold text-ink">{t("Blog posts")}</p>
            <p className="mb-3 text-center text-xs text-muted">{t("The newest ones from your blog. See the preview for how they look.")}</p>
            {Array.from({ length: b.max }, (_, i) => (
              <p key={i} className="flex items-center gap-3 border-b border-line py-2">
                {b.pictures && <ImageIcon size={16} className="text-muted" />} <span className="h-2 flex-1 rounded bg-mist" />
              </p>
            ))}
          </div>
        );
      case "social":
        return <p style={{ textAlign: centre, color: theme.accent, fontSize: 14, textDecoration: "underline" }}>{b.links.map((l) => t(SOCIAL_NAMES[l.network])).join("   ") || t("Add your networks")}</p>;
      case "html":
        return <iframe title={t("HTML block")} sandbox="" srcDoc={b.html || `<p style='font-family:sans-serif;color:#888'>${t("Your HTML")}</p>`} className="pointer-events-none h-40 w-full bg-white" />;
    }
  };
  return <div style={{ background, padding: pad, borderRadius: background ? r : 0 }}>{view()}</div>;
}
