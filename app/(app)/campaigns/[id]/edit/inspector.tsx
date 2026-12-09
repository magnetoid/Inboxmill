"use client";

import { useEffect, useState } from "react";
import { MediaPicker } from "@/components/media-picker";
import { Dialog } from "@/app/(app)/forms/forms-client";
import { field, quiet } from "@/app/(app)/forms/styles";
import { SOCIAL_NAMES } from "@/lib/email/social-names";
import type { Block, BlockStyle } from "@/lib/email/blocks";
import type { Theme, ThemePatch } from "@/lib/email/theme";
import { findProductsAction } from "../../actions";
import type { TrackBlock } from "./canvas";
import { blockMeta, putIn } from "./blank";

const label = "block text-[13px] font-medium";
const inp = `${field} mt-1`;

export function ColorField({ name, value, fallback, onChange }: { name: string; value: string | undefined; fallback: string; onChange: (v: string | undefined) => void }) {
  return (
    <div className="flex items-center justify-between gap-2 text-[13px] font-medium">
      <label className="flex items-center gap-2">
        <input type="color" value={value ?? fallback} onChange={(e) => onChange(e.target.value)} className="h-7 w-9 rounded border border-line" />
        {name}
      </label>
      {value && (
        <button type="button" onClick={() => onChange(undefined)} className="text-xs font-normal text-muted hover:underline" aria-label={`Reset ${name.toLowerCase()}`}>
          Reset
        </button>
      )}
    </div>
  );
}

/** What can be set on the chosen block. */
export function Inspector({ b, theme, onChange, trackBlock }: { b: Block; theme: Theme; onChange: (b: Block) => void; trackBlock: TrackBlock }) {
  const [picking, setPicking] = useState<"media" | "product" | null>(null);
  const style = (patch: Partial<BlockStyle>) => {
    const next = Object.fromEntries(Object.entries({ ...b.style, ...patch }).filter(([, v]) => v !== undefined && v !== ""));
    onChange({ ...b, style: Object.keys(next).length ? next : undefined } as Block);
  };
  const aligned = b.type !== "divider" && b.type !== "spacer" && b.type !== "columns" && b.type !== "html";
  const alignment = b.type === "heading" ? b.align : (b.style?.align ?? (b.type === "text" ? "left" : "center"));

  return (
    <section aria-label={`${blockMeta[b.type][0]} settings`} className="space-y-3">
      <h2 className="font-display text-base font-semibold">{blockMeta[b.type][0]}</h2>
      {(b.type === "heading" || b.type === "text") && <p className="text-xs text-muted">Click it in the email and write.</p>}

      {b.type === "image" && (
        <>
          <button type="button" className={quiet} onClick={() => setPicking("media")}>
            Choose a picture
          </button>
          <label className={label}>
            Image address
            <input className={inp} placeholder="https://" value={b.src} onChange={(e) => onChange({ ...b, src: e.target.value })} />
          </label>
          <label className={label}>
            Image description
            <input className={inp} value={b.alt} maxLength={300} onChange={(e) => onChange({ ...b, alt: e.target.value })} />
            <span className="block text-xs font-normal text-muted">For people who cannot see it.</span>
          </label>
          <label className={label}>
            Image link
            <input className={inp} placeholder="https://" value={b.href ?? ""} onChange={(e) => onChange({ ...b, href: e.target.value || undefined })} />
          </label>
          <label className={label}>
            Width, {b.width ?? 100}%
            <input type="range" min={10} max={100} step={5} value={b.width ?? 100} onChange={(e) => onChange({ ...b, width: Number(e.target.value) === 100 ? undefined : Number(e.target.value) })} className="mt-1 w-full accent-blue" />
          </label>
        </>
      )}
      {b.type === "button" && (
        <>
          <label className={label}>
            Button label
            <input className={inp} value={b.label} maxLength={100} onChange={(e) => onChange({ ...b, label: e.target.value })} onFocus={(e) => {
                const el = e.currentTarget;
                trackBlock(b.id, (x, tag) => (x.type === "button" ? { ...x, label: putIn(el, x.label, tag) } : x));
              }} />
          </label>
          <label className={label}>
            Button link
            <input className={inp} placeholder="https://" value={b.href} onChange={(e) => onChange({ ...b, href: e.target.value })} />
          </label>
        </>
      )}
      {b.type === "product" && (
        <>
          <button type="button" className={quiet} onClick={() => setPicking("product")}>
            Choose a product
          </button>
          {(["name", "price", "image", "href", "label"] as const).map((k) => (
            <label key={k} className={label}>
              {{ name: "Product name", price: "Price", image: "Picture address", href: "Product link", label: "Button label" }[k]}
              <input className={inp} value={b[k] ?? ""} onChange={(e) => onChange({ ...b, [k]: e.target.value })} />
            </label>
          ))}
        </>
      )}
      {b.type === "social" && (
        <>
          {b.links.map((l, i) => (
            <div key={i} className="flex gap-1.5">
              <select aria-label="Network" className={`${field} w-32`} value={l.network} onChange={(e) => onChange({ ...b, links: b.links.map((x, j) => (j === i ? { ...x, network: e.target.value as typeof l.network } : x)) })}>
                {Object.entries(SOCIAL_NAMES).map(([k, n]) => (
                  <option key={k} value={k}>
                    {n}
                  </option>
                ))}
              </select>
              <input aria-label="Network link" placeholder="https://" className={field} value={l.url} onChange={(e) => onChange({ ...b, links: b.links.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)) })} />
              <button type="button" aria-label="Remove network" className="px-1 text-muted hover:text-stamp" onClick={() => onChange({ ...b, links: b.links.filter((_, j) => j !== i) })}>
                ×
              </button>
            </div>
          ))}
          {b.links.length < 8 && (
            <button type="button" className={quiet} onClick={() => onChange({ ...b, links: [...b.links, { network: "instagram", url: "" }] })}>
              Add a network
            </button>
          )}
        </>
      )}
      {b.type === "spacer" && (
        <label className={label}>
          Space size
          <select className={inp} value={b.size} onChange={(e) => onChange({ ...b, size: e.target.value as "s" | "m" | "l" })}>
            <option value="s">Small</option>
            <option value="m">Medium</option>
            <option value="l">Large</option>
          </select>
        </label>
      )}
      {b.type === "html" && (
        <label className={label}>
          HTML
          <textarea rows={10} spellCheck={false} className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2 font-mono text-xs" value={b.html} onChange={(e) => onChange({ ...b, html: e.target.value })} />
          <span className="block text-xs font-normal text-muted">Scripts, forms and frames are left out: email programs do not run them.</span>
        </label>
      )}
      {b.type === "columns" && (
        <label className={label}>
          Columns
          <select
            className={inp}
            value={b.columns.length}
            onChange={(e) => {
              // Going from three to two keeps the third column's blocks, at the end of the second.
              const c = b.columns;
              onChange({ ...b, columns: e.target.value === "3" ? [...c, []].slice(0, 3) : [c[0], c.slice(1).flat()] });
            }}
          >
            <option value={2}>Two</option>
            <option value={3}>Three</option>
          </select>
          <span className="block text-xs font-normal text-muted">On a phone they go under each other.</span>
        </label>
      )}

      {aligned && (
        <label className={label}>
          Alignment
          <select className={inp} value={alignment} onChange={(e) => (b.type === "heading" ? onChange({ ...b, align: e.target.value as typeof b.align }) : style({ align: e.target.value as BlockStyle["align"] }))}>
            <option value="left">Left</option>
            <option value="center">Centre</option>
            <option value="right">Right</option>
          </select>
        </label>
      )}
      {b.type !== "image" && b.type !== "spacer" && b.type !== "columns" && b.type !== "html" && b.type !== "social" && <ColorField name={b.type === "divider" ? "Line colour" : "Text colour"} value={b.style?.color} fallback={b.type === "button" ? "#ffffff" : b.type === "divider" ? "#e2e7ee" : theme.ink} onChange={(color) => style({ color })} />}
      {b.type !== "spacer" && <ColorField name={b.type === "button" ? "Button colour" : "Background"} value={b.style?.background} fallback={b.type === "button" ? theme.accent : theme.surface} onChange={(background) => style({ background })} />}
      {b.type !== "spacer" && b.type !== "divider" && (
        <label className={label}>
          Space around it
          <select className={inp} value={b.style?.pad ?? ""} onChange={(e) => style({ pad: (e.target.value || undefined) as BlockStyle["pad"] })}>
            <option value="">None</option>
            <option value="s">Small</option>
            <option value="m">Medium</option>
            <option value="l">Large</option>
          </select>
        </label>
      )}

      {picking === "media" && b.type === "image" && (
        <MediaPicker
          imagesOnly
          onClose={() => setPicking(null)}
          onPick={(m) => {
            onChange({ ...b, src: m.url, alt: b.alt || m.alt });
            setPicking(null);
          }}
        />
      )}
      {picking === "product" && b.type === "product" && (
        <ProductPicker
          onClose={() => setPicking(null)}
          onPick={(p) => {
            onChange({ ...b, name: p.name, price: p.price, image: p.image ?? undefined, href: p.url ?? "" });
            setPicking(null);
          }}
        />
      )}
    </section>
  );
}

type Found = { id: string; name: string; price: string; image: string | null; url: string | null };
function ProductPicker({ onPick, onClose }: { onPick: (p: Found) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [list, setList] = useState<Found[] | null>(null);
  useEffect(() => {
    let current = true;
    const t = setTimeout(() => findProductsAction(q).then((r) => current && setList(r)), 200);
    return () => {
      current = false;
      clearTimeout(t);
    };
  }, [q]);
  return (
    <Dialog label="Choose a product" title="Choose a product" onClose={onClose}>
      <input className={field} aria-label="Search products" placeholder="Search by name" value={q} onChange={(e) => setQ(e.target.value)} />
      {list?.length === 0 && <p className="text-[13px] text-muted">{q ? "Nothing with that name." : "No products yet. Connect your shop in Settings."}</p>}
      <ul className="max-h-[50vh] divide-y divide-line overflow-y-auto">
        {list?.map((p) => (
          <li key={p.id}>
            <button type="button" onClick={() => onPick(p)} className="flex w-full items-center gap-3 py-2 text-left hover:bg-mist">
              <span className="h-10 w-10 shrink-0 overflow-hidden rounded bg-mist">{p.image && <img src={p.image} alt="" className="h-full w-full object-cover" />}</span>
              <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium">{p.name}</span>
              <span className="num text-[13px] text-muted">{p.price}</span>
            </button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

/** The look of the whole email. Empty values come from the brand. */
export function ThemeFields({ value, base, onChange }: { value: ThemePatch; base: Theme; onChange: (v: ThemePatch) => void }) {
  const set = (k: keyof ThemePatch, v: string | undefined) => {
    const next = { ...value, [k]: v || undefined };
    onChange(Object.fromEntries(Object.entries(next).filter(([, x]) => x !== undefined)) as ThemePatch);
  };
  return (
    <div className="space-y-3">
      <ColorField name="Buttons and links" value={value.accent} fallback={base.accent} onChange={(v) => set("accent", v)} />
      <ColorField name="Text" value={value.ink} fallback={base.ink} onChange={(v) => set("ink", v)} />
      <ColorField name="Behind the email" value={value.background} fallback={base.background} onChange={(v) => set("background", v)} />
      <ColorField name="The email itself" value={value.surface} fallback={base.surface} onChange={(v) => set("surface", v)} />
      <label className={label}>
        Letters
        <select className={inp} value={value.font ?? ""} onChange={(e) => set("font", e.target.value)}>
          <option value="">Standard</option>
          <option value="sans">Plain</option>
          <option value="serif">Book</option>
          <option value="mono">Typewriter</option>
        </select>
      </label>
      <label className={label}>
        Corners
        <select className={inp} value={value.corners ?? ""} onChange={(e) => set("corners", e.target.value)}>
          <option value="">Standard</option>
          <option value="round">Round</option>
          <option value="square">Square</option>
        </select>
      </label>
    </div>
  );
}
