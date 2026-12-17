"use client";

// What both editors share: which block is chosen, adding, moving and dragging, pictures dropped from the computer, and the keys.
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { DndContext, DragOverlay, PointerSensor, pointerWithin, useSensor, useSensors, type CollisionDetection, type DragEndEvent, type DragMoveEvent } from "@dnd-kit/core";
import { MediaPicker, uploadFile } from "@/components/media-picker";
import { useT } from "@/components/i18n";
import { m } from "@/lib/i18n/translate";
import { SHOP_BLOCKS, type Block } from "@/lib/email/blocks";
import { SECTIONS } from "@/lib/email/designs";
import type { Brand, Theme } from "@/lib/email/theme";
import { copyBlock, findBlock, insertBlocks, moveBlock, removeBlock, replaceBlock, spotAfter } from "@/lib/email/tree";
import { blank, blockMeta, localBlocks, newId } from "./blank";
import type { Track, TrackBlock } from "./look";
import { fitsHere, usePageForms } from "./page-context";

/** What can be put in: a kind of block, or a ready section as "section:<id>". */
export type Kind = Block["type"] | `section:${string}`;
export type Tab = "block" | "blocks" | "look" | "page";
export type Spot = { place: string; index: number };
/** Where something lands. `line`: the blue line is drawn by this block. `fill`: an empty picture that takes the file. */
type Drop = Spot & { line: { id: string; after: boolean } | null; fill?: string };

type Given = { blocks: Block[]; theme: Theme; brand: Brand; /** A shop is connected. */ shop: boolean; selected: string | null; onSelect: (id: string | null) => void; onChange: (blocks: Block[]) => void; track?: Track; trackBlock?: TrackBlock; /** Opens the list of saved blocks. */ onSaved?: () => void };
type Builder = Omit<Given, "onSelect" | "onChange"> & {
  page: boolean;
  drop: Drop | null;
  dragging: boolean;
  tab: Tab;
  setTab: (t: Tab) => void;
  /** Where the list of blocks is open in the email itself. */
  adding: Spot | null;
  setAdding: (s: Spot | null) => void;
  select: (id: string | null) => void;
  change: (b: Block) => void;
  kinds: Block["type"][];
  add: (kind: Kind, at?: Spot) => void;
  remove: (id: string) => void;
  copy: (id: string) => void;
  /** One place up or down, or null when it is there already. */
  step: (id: string, by: -1 | 1) => (() => void) | null;
  choosePicture: (id: string) => void;
  files: { over: (e: React.DragEvent) => void; leave: (e: React.DragEvent) => void; drop: (e: React.DragEvent) => void };
  busy: boolean;
  error: string | null;
};
const Context = createContext<Builder | null>(null);
export const useBuilder = () => useContext(Context)!;

const NAME = Object.fromEntries(SECTIONS.map((s) => [`section:${s.id}`, s.name]));
const hasFiles = (e: { dataTransfer: DataTransfer | null }) => !!e.dataTransfer?.types.includes("Files");
const isPicture = (f: File) => /^image\/(jpeg|png|gif|webp)$/.test(f.type);

export function BuilderProvider({ children, onSelect, onChange, ...given }: Given & { children: React.ReactNode }) {
  const t = useT();
  const { blocks, shop } = given;
  // Undo can take the chosen block away.
  const selected = given.selected && findBlock(blocks, given.selected) ? given.selected : null;
  const page = !!usePageForms();
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  const [tab, setTab] = useState<Tab>(selected ? "block" : "blocks");
  const [adding, setAdding] = useState<Spot | null>(null);
  const [picking, setPicking] = useState<string | null>(null);
  const [uploads, setUploads] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const select = (id: string | null) => {
    onSelect(id);
    if (id) setTab("block");
  };
  const make = (kind: Kind): Block[] => (kind.startsWith("section:") ? localBlocks(t, SECTIONS.find((s) => `section:${s.id}` === kind)?.blocks ?? []).map((b) => copyBlock(b, newId)) : [blank[kind as Block["type"]](t)]);
  /** It holds columns, so it cannot stand inside one. */
  const whole = (id: string) => {
    if (id.startsWith("new:section:")) return !!SECTIONS.find((s) => `new:section:${s.id}` === id)?.blocks.some((b) => b.type === "columns");
    return id === "new:columns" || findBlock(blocks, id)?.block.type === "columns";
  };
  const show = (id: string) => requestAnimationFrame(() => document.querySelector(`[data-block-id="${id}"]`)?.scrollIntoView({ block: "nearest" }));
  const add = (kind: Kind, at?: Spot) => {
    const list = make(kind);
    const wide = whole(`new:${kind}`);
    const spot = at && (!wide || at.place === "root") ? at : spotAfter(blocks, at ? at.place.split(":")[0] : selected, wide);
    const next = insertBlocks(blocks, list, spot.place, spot.index);
    setAdding(null);
    if (next === blocks) return;
    onChange(next);
    select(list[0].id);
    show(list[0].id);
  };
  const remove = (id: string) => {
    onChange(removeBlock(blocks, id));
    onSelect(null);
  };
  const copy = (id: string) => {
    const at = findBlock(blocks, id);
    if (!at) return;
    const c = copyBlock(at.block, newId);
    onChange(insertBlocks(blocks, [c], at.place, at.index + 1));
    select(c.id);
  };
  const step = (id: string, by: -1 | 1) => {
    const at = findBlock(blocks, id);
    if (!at || (by < 0 ? at.index === 0 : at.index === at.count - 1)) return null;
    return () => onChange(moveBlock(blocks, id, at.place, at.index + (by < 0 ? -1 : 2)));
  };

  /** Something that cannot stand in a column lands after the columns, and the line says so. */
  const allowed = (d: Drop, wide: boolean): Drop => {
    if (!wide || d.place === "root") return d;
    const id = d.place.split(":")[0];
    return { ...spotAfter(blocks, id, true), line: { id, after: true } };
  };
  const onBlock = (id: string, after: boolean): Drop | null => {
    const hit = findBlock(blocks, id);
    return hit && { place: hit.place, index: hit.index + (after ? 1 : 0), line: { id, after } };
  };
  const atEnd = (place: string): Drop => {
    const [id, n] = place.split(":");
    const c = place === "root" ? null : findBlock(blocks, id)?.block;
    return { place, index: place === "root" ? blocks.length : c?.type === "columns" ? (c.columns[Number(n)]?.length ?? 0) : 0, line: null };
  };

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
    const d = id.startsWith("at:") ? onBlock(id.slice(3), (pointer.current?.y ?? 0) > e.over!.rect.top + e.over!.rect.height / 2) : atEnd(id.slice(3));
    return d && allowed(d, whole(String(e.active.id)));
  };

  // Pictures from the computer. An upload takes a moment and the email may change meanwhile, so the place is looked up again at the end.
  const latest = useRef({ blocks, onChange });
  latest.current = { blocks, onChange };
  // Once this email, or this version of it, is no longer on screen, a picture still on its way must not change anything. It stays in the library.
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => void (here.current = false);
  }, []);
  const underPointer = (e: React.DragEvent): Drop => {
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const at = el?.closest<HTMLElement>("[data-block-id]");
    const place = el?.closest<HTMLElement>("[data-place]");
    // A column's own empty room is inside the columns block: the column is the closer of the two.
    if (at && !(place && at.contains(place))) {
      const b = findBlock(blocks, at.dataset.blockId!)?.block;
      const r = at.getBoundingClientRect();
      const d = onBlock(at.dataset.blockId!, e.clientY > r.top + r.height / 2);
      if (d && b?.type === "image" && !b.src) return { ...d, line: null, fill: b.id };
      if (d) return d;
    }
    return atEnd(place?.dataset.place ?? "root");
  };
  const upload = async (list: File[], to: Drop) => {
    const good = list.filter(isPicture);
    setError(good.length < list.length ? t("Only pictures can be dropped here: JPEG, PNG, GIF or WebP.") : null);
    if (!good.length) return;
    setUploads((n) => n + 1);
    let spot = to;
    for (const file of good) {
      const r = await uploadFile(file);
      if (!here.current) return;
      if ("error" in r) {
        setError(`${file.name}: ${t(r.error)}`);
        continue;
      }
      const now = latest.current;
      const waiting = spot.fill ? findBlock(now.blocks, spot.fill)?.block : null;
      const { url, alt } = r.media;
      const put = (next: Block[]) => {
        // The next picture needs the email with this one in it, before the screen is drawn again.
        latest.current = { ...now, blocks: next };
        now.onChange(next);
      };
      let id: string;
      if (waiting?.type === "image" && !waiting.src) {
        id = waiting.id;
        put(replaceBlock(now.blocks, { ...waiting, src: url, alt: waiting.alt || alt }));
      } else {
        const b: Block = { id: newId(), type: "image", src: url, alt };
        id = b.id;
        const near = spot.line && findBlock(now.blocks, spot.line.id);
        const goes = near ? { place: near.place, index: near.index + (spot.line!.after ? 1 : 0) } : spot;
        const next = insertBlocks(now.blocks, [b], goes.place, goes.index);
        // Its column went away while the picture was on its way.
        put(next === now.blocks ? [...now.blocks, b] : next);
      }
      spot = { place: "root", index: 0, line: { id, after: true } };
    }
    setUploads((n) => n - 1);
  };
  const files = {
    over: (e: React.DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setDrop(underPointer(e));
    },
    leave: (e: React.DragEvent) => {
      if (hasFiles(e) && !e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop(null);
    },
    drop: (e: React.DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setDrop(null);
      void upload([...e.dataTransfer.files], underPointer(e));
    },
  };
  useEffect(() => {
    // A picture let go beside the email would open in its place, and what was written would be gone from the screen.
    const stay = (e: DragEvent) => {
      if (hasFiles(e) && !(e.target as HTMLElement).closest?.("input")) e.preventDefault();
    };
    window.addEventListener("dragover", stay);
    window.addEventListener("drop", stay);
    return () => {
      window.removeEventListener("dragover", stay);
      window.removeEventListener("drop", stay);
    };
  }, []);

  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    const el = e.target as HTMLElement;
    const here = el === document.body || !!el.closest("[data-builder]");
    if (!here || e.defaultPrevented || document.querySelector('[role="dialog"]')) return;
    if (e.key === "Escape") {
      if (adding) return setAdding(null);
      if (el.isContentEditable || /^(INPUT|TEXTAREA)$/.test(el.tagName)) return el.blur();
      return onSelect(null);
    }
    if (!selected || adding || el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return;
    const command = e.metaKey || e.ctrlKey;
    const act =
      (e.key === "Delete" || e.key === "Backspace") && !command && !e.altKey ? () => remove(selected)
      : e.key.toLowerCase() === "d" && command && !e.shiftKey && !e.altKey ? () => copy(selected)
      : e.altKey && e.key === "ArrowUp" ? (step(selected, -1) ?? (() => {}))
      : e.altKey && e.key === "ArrowDown" ? (step(selected, 1) ?? (() => {}))
      : null;
    if (!act) return;
    e.preventDefault();
    act();
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  const kinds = (Object.keys(blank) as Block["type"][]).filter((k) => fitsHere(k, page) && (shop || !SHOP_BLOCKS.includes(k)));
  const name = dragging && (NAME[dragging] ?? blockMeta[dragging as Block["type"]]?.[0]);
  return (
    <Context.Provider
      value={{
        ...given, selected, page, drop, dragging: !!dragging, tab: tab === "block" && !selected ? "blocks" : tab, setTab, adding, setAdding, select, kinds, add, remove, copy, step, files, error, busy: uploads > 0,
        change: (b) => onChange(replaceBlock(blocks, b)),
        choosePicture: setPicking,
      }}
    >
      <DndContext
        sensors={sensors}
        collisionDetection={detect}
        onDragStart={(e) => {
          const id = String(e.active.id);
          setAdding(null);
          setDragging(id.startsWith("new:") ? id.slice(4) : (findBlock(blocks, id)?.block.type ?? null));
        }}
        onDragMove={(e) => setDrop(where(e))}
        onDragCancel={() => (setDragging(null), setDrop(null))}
        onDragEnd={(e) => {
          const to = where(e);
          const id = String(e.active.id);
          setDragging(null);
          setDrop(null);
          if (!to) return;
          if (id.startsWith("new:")) add(id.slice(4) as Kind, to);
          else onChange(moveBlock(blocks, id, to.place, to.index));
        }}
      >
        {children}
        <DragOverlay dropAnimation={null}>{name && <span className="inline-flex h-9 items-center rounded-lg border border-blue bg-surface px-3 text-[13px] font-medium text-blue shadow-lg">{t(name)}</span>}</DragOverlay>
      </DndContext>
      {picking && (
        <MediaPicker
          imagesOnly
          onClose={() => setPicking(null)}
          onPick={(x) => {
            const b = findBlock(blocks, picking)?.block;
            if (b?.type === "image") onChange(replaceBlock(blocks, { ...b, src: x.url, alt: b.alt || x.alt }));
            setPicking(null);
          }}
        />
      )}
    </Context.Provider>
  );
}

/** The groups in the list of blocks. What is in none of them stands under "More". */
export const GROUPS: [string, Block["type"][]][] = [
  [m("Basics"), ["heading", "text", "image", "button", "columns", "divider", "spacer"]],
  [m("From your shop"), [...SHOP_BLOCKS]],
];
