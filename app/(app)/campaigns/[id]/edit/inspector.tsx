"use client";

import { useEffect, useState } from "react";
import { MediaPicker } from "@/components/media-picker";
import { Dialog } from "@/app/(app)/forms/forms-client";
import { field, quiet } from "@/app/(app)/forms/styles";
import type { Size } from "@/lib/email/sizes";
import { SOCIAL_NAMES } from "@/lib/email/social-names";
import type { Block, BlockStyle } from "@/lib/email/blocks";
import type { Theme, ThemePatch } from "@/lib/email/theme";
import { findProductsAction } from "../../actions";
import type { TrackBlock } from "./look";
import { CountdownFields, CouponBlockFields, OnlyFields, PageFormFields, PostsFields, ReviewsFields, SurveyFields } from "./block-fields";
import { blockMeta, putIn, SOURCES } from "./blank";
import { usePageForms } from "./page-context";
import type { Filter } from "@/lib/contacts/filter-types";
import { useT } from "@/components/i18n";

const label = "block text-[13px] font-medium";
const inp = `${field} mt-1`;
const URL_HINT = "https://";

/** `name` comes translated. */
export function ColorField({ name, value, fallback, onChange }: { name: string; value: string | undefined; fallback: string; onChange: (v: string | undefined) => void }) {
  const t = useT();
  return (
    <div className="flex items-center justify-between gap-2 text-[13px] font-medium">
      <label className="flex items-center gap-2">
        <input type="color" value={value ?? fallback} onChange={(e) => onChange(e.target.value)} className="h-7 w-9 rounded border border-line" />
        {name}
      </label>
      {value && (
        <button type="button" onClick={() => onChange(undefined)} className="text-xs font-normal text-muted hover:underline" aria-label={t("Reset {thing}", { thing: t.locale === "de" ? name : name.toLowerCase() })}>
          {t("Reset")}
        </button>
      )}
    </div>
  );
}

/** What can be set on the chosen block. */
export function Inspector({ b, theme, onChange, trackBlock, savedFilters, saved }: { b: Block; theme: Theme; onChange: (b: Block) => void; trackBlock: TrackBlock; savedFilters: { id: string; name: string; filter: Filter }[]; /** The part about saved blocks. */ saved?: React.ReactNode }) {
  const t = useT();
  const page = !!usePageForms();
  const [picking, setPicking] = useState<"media" | "product" | null>(null);
  const style = (patch: Partial<BlockStyle>) => {
    const next = Object.fromEntries(Object.entries({ ...b.style, ...patch }).filter(([, v]) => v !== undefined && v !== ""));
    onChange({ ...b, style: Object.keys(next).length ? next : undefined } as Block);
  };
  const aligned = b.type !== "divider" && b.type !== "spacer" && b.type !== "columns" && b.type !== "html" && b.type !== "form";
  const alignment = b.type === "heading" ? b.align : (b.style?.align ?? (b.type === "text" ? "left" : "center"));

  return (
    <section aria-label={t("{block} settings", { block: t(blockMeta[b.type][0]) })} className="space-y-3">
      <h2 className="font-display text-base font-semibold">{t(blockMeta[b.type][0])}</h2>
      {(b.type === "heading" || b.type === "text") && <p className="text-xs text-muted">{page ? t("Click it in the page and write.") : t("Click it in the email and write.")}</p>}

      {b.type === "image" && (
        <>
          <button type="button" className={quiet} onClick={() => setPicking("media")}>
            {t("Choose a picture")}
          </button>
          <label className={label}>
            {t("Image address")}
            <input className={inp} placeholder={URL_HINT} value={b.src} onChange={(e) => onChange({ ...b, src: e.target.value })} />
          </label>
          <label className={label}>
            {t("Image description")}
            <input className={inp} value={b.alt} maxLength={300} onChange={(e) => onChange({ ...b, alt: e.target.value })} />
            <span className="block text-xs font-normal text-muted">{t("For people who cannot see it.")}</span>
          </label>
          <label className={label}>
            {t("Image link")}
            <input className={inp} placeholder={URL_HINT} value={b.href ?? ""} onChange={(e) => onChange({ ...b, href: e.target.value || undefined })} />
          </label>
          <label className={label}>
            {t("Width, {n}%", { n: b.width ?? 100 })}
            <input type="range" min={10} max={100} step={5} value={b.width ?? 100} onChange={(e) => onChange({ ...b, width: Number(e.target.value) === 100 ? undefined : Number(e.target.value) })} className="mt-1 w-full accent-blue" />
          </label>
        </>
      )}
      {(b.type === "heading" || b.type === "button") && (
        <label className={label}>
          {t("Size")}
          <select className={inp} value={b.size ?? "m"} onChange={(e) => onChange({ ...b, size: e.target.value === "m" ? undefined : (e.target.value as Size) })}>
            <option value="s">{t("Small")}</option>
            <option value="m">{t("Medium")}</option>
            <option value="l">{t("Large")}</option>
          </select>
        </label>
      )}
      {b.type === "button" && (
        <>
          <label className="flex items-center gap-2 text-[13px] font-medium">
            <input type="checkbox" checked={!!b.wide} onChange={(e) => onChange({ ...b, wide: e.target.checked || undefined })} className="h-4 w-4 accent-blue" />
            {t("Full width")}
          </label>
          <label className={label}>
            {t("Button label")}
            <input className={inp} value={b.label} maxLength={100} onChange={(e) => onChange({ ...b, label: e.target.value })} onFocus={(e) => {
                const el = e.currentTarget;
                trackBlock(b.id, (x, tag) => (x.type === "button" ? { ...x, label: putIn(el, x.label, tag) } : x));
              }} />
          </label>
          <label className={label}>
            {t("Button link")}
            <input className={inp} placeholder={URL_HINT} value={b.href} onChange={(e) => onChange({ ...b, href: e.target.value })} />
          </label>
        </>
      )}
      {b.type === "product" && (
        <>
          <button type="button" className={quiet} onClick={() => setPicking("product")}>
            {t("Choose a product")}
          </button>
          {(["name", "price", "image", "href", "label"] as const).map((k) => (
            <label key={k} className={label}>
              {{ name: t("Product name"), price: t("Price"), image: t("Picture address"), href: t("Product link"), label: t("Button label") }[k]}
              <input className={inp} value={b[k] ?? ""} onChange={(e) => onChange({ ...b, [k]: e.target.value })} />
            </label>
          ))}
        </>
      )}
      {b.type === "order" && (
        <>
          <p className="text-xs text-muted">{t("What they bought and the total. In a flow about an order it is that order, elsewhere their last one. Someone without an order gets the email without this part.")}</p>
          <label className="flex items-center gap-2 text-[13px] font-medium">
            <input type="checkbox" checked={b.pictures} onChange={(e) => onChange({ ...b, pictures: e.target.checked })} className="h-4 w-4 accent-blue" />
            {t("Show pictures")}
          </label>
        </>
      )}
      {b.type === "products" && (
        <>
          <label className={label}>
            {t("Show")}
            <select className={inp} value={b.source} onChange={(e) => onChange({ ...b, source: e.target.value as typeof b.source })}>
              {Object.entries(SOURCES).map(([k, [name]]) => (
                <option key={k} value={k}>
                  {t(name)}
                </option>
              ))}
            </select>
            <span className="block text-xs font-normal text-muted">
              {t(SOURCES[b.source][1])} {t("Someone with nothing to show gets the email without this part.")}
            </span>
          </label>
          {b.source !== "subject" && (
            <div className="grid grid-cols-2 gap-2">
              <label className={label}>
                {t("At most")}
                <select className={inp} value={b.max} onChange={(e) => onChange({ ...b, max: Number(e.target.value) })}>
                  {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
              </label>
              <label className={label}>
                {t("In a row")}
                <select className={inp} value={b.perRow} onChange={(e) => onChange({ ...b, perRow: Number(e.target.value) })}>
                  {[1, 2, 3].map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
              </label>
            </div>
          )}
          <OnlyFields b={b} onChange={onChange} />
          <label className={label}>
            {t("Button label")}
            <input className={inp} value={b.label} maxLength={100} onChange={(e) => onChange({ ...b, label: e.target.value })} />
          </label>
        </>
      )}
      {b.type === "countdown" && <CountdownFields b={b} onChange={onChange} />}
      {b.type === "coupon" && <CouponBlockFields b={b} onChange={onChange} />}
      {b.type === "ask_review" && (
        <>
          <p className="text-xs text-muted">{t("The products of their order they have not reviewed yet, each with five stars. A click opens a page where they write the rest. In a flow about an order it is that order, elsewhere their last one.")}</p>
          <label className="flex items-center gap-2 text-[13px] font-medium">
            <input type="checkbox" checked={b.pictures} onChange={(e) => onChange({ ...b, pictures: e.target.checked })} className="h-4 w-4 accent-blue" />
            {t("Show pictures")}
          </label>
        </>
      )}
      {b.type === "reviews" && <ReviewsFields b={b} onChange={onChange} />}
      {b.type === "survey" && <SurveyFields b={b} onChange={onChange} />}
      {b.type === "form" && <PageFormFields b={b} onChange={onChange} />}
      {b.type === "posts" && <PostsFields b={b} onChange={onChange} />}
      {b.type === "social" && (
        <>
          {b.links.map((l, i) => (
            <div key={i} className="flex gap-1.5">
              <select aria-label={t("Network")} className={`${field} w-32`} value={l.network} onChange={(e) => onChange({ ...b, links: b.links.map((x, j) => (j === i ? { ...x, network: e.target.value as typeof l.network } : x)) })}>
                {Object.entries(SOCIAL_NAMES).map(([k, n]) => (
                  <option key={k} value={k}>
                    {t(n)}
                  </option>
                ))}
              </select>
              <input aria-label={t("Network link")} placeholder={URL_HINT} className={field} value={l.url} onChange={(e) => onChange({ ...b, links: b.links.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)) })} />
              <button type="button" aria-label={t("Remove network")} className="px-1 text-muted hover:text-stamp" onClick={() => onChange({ ...b, links: b.links.filter((_, j) => j !== i) })}>
                ×
              </button>
            </div>
          ))}
          {b.links.length < 8 && (
            <button type="button" className={quiet} onClick={() => onChange({ ...b, links: [...b.links, { network: "instagram", url: "" }] })}>
              {t("Add a network")}
            </button>
          )}
        </>
      )}
      {b.type === "spacer" && (
        <label className={label}>
          {t("Space size")}
          <select className={inp} value={b.size} onChange={(e) => onChange({ ...b, size: e.target.value as "s" | "m" | "l" })}>
            <option value="s">{t("Small")}</option>
            <option value="m">{t("Medium")}</option>
            <option value="l">{t("Large")}</option>
          </select>
        </label>
      )}
      {b.type === "html" && (
        <label className={label}>
          HTML
          <textarea rows={10} spellCheck={false} className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2 font-mono text-xs" value={b.html} onChange={(e) => onChange({ ...b, html: e.target.value })} />
          <span className="block text-xs font-normal text-muted">{t("Scripts, forms and frames are left out: email programs do not run them.")}</span>
        </label>
      )}
      {b.type === "columns" && (
        <label className={label}>
          {t("Columns")}
          <select
            className={inp}
            value={b.columns.length}
            onChange={(e) => {
              // Going from three to two keeps the third column's blocks, at the end of the second.
              const c = b.columns;
              onChange({ ...b, wide: undefined, columns: e.target.value === "3" ? [...c, []].slice(0, 3) : [c[0], c.slice(1).flat()] });
            }}
          >
            <option value={2}>{t("Two")}</option>
            <option value={3}>{t("Three")}</option>
          </select>
          <span className="block text-xs font-normal text-muted">{t("On a phone they go under each other.")}</span>
        </label>
      )}

      {b.type === "columns" && b.columns.length === 2 && (
        <label className={label}>
          {t("Widths")}
          <select className={inp} value={b.wide ?? ""} onChange={(e) => onChange({ ...b, wide: (e.target.value || undefined) as typeof b.wide })}>
            <option value="">{t("Equal")}</option>
            <option value="left">{t("Wider on the left")}</option>
            <option value="right">{t("Wider on the right")}</option>
          </select>
        </label>
      )}

      {aligned && (
        <label className={label}>
          {t("Alignment")}
          <select className={inp} value={alignment} onChange={(e) => (b.type === "heading" ? onChange({ ...b, align: e.target.value as typeof b.align }) : style({ align: e.target.value as BlockStyle["align"] }))}>
            <option value="left">{t("Left")}</option>
            <option value="center">{t("Centre")}</option>
            <option value="right">{t("Right")}</option>
          </select>
        </label>
      )}
      {b.type !== "image" && b.type !== "spacer" && b.type !== "columns" && b.type !== "html" && b.type !== "social" && b.type !== "form" && <ColorField name={b.type === "divider" ? t("Line colour") : t("Text colour")} value={b.style?.color} fallback={b.type === "button" ? "#ffffff" : b.type === "divider" ? "#e2e7ee" : theme.ink} onChange={(color) => style({ color })} />}
      {b.type !== "spacer" && <ColorField name={b.type === "button" ? t("Button colour") : t("Background")} value={b.style?.background} fallback={b.type === "button" ? theme.accent : theme.surface} onChange={(background) => style({ background })} />}
      {b.type !== "spacer" && b.type !== "divider" && (
        <label className={label}>
          {t("Space around it")}
          <select className={inp} value={b.style?.pad ?? ""} onChange={(e) => style({ pad: (e.target.value || undefined) as BlockStyle["pad"] })}>
            <option value="">{t("None")}</option>
            <option value="s">{t("Small")}</option>
            <option value="m">{t("Medium")}</option>
            <option value="l">{t("Large")}</option>
          </select>
        </label>
      )}

      {!page && <ShowTo b={b} savedFilters={savedFilters} onChange={onChange} />}
      {saved}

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

/** Who gets this block. Keeps a copy of the filter, so changing the saved one later does not change an email that is ready. */
function ShowTo({ b, savedFilters, onChange }: { b: Block; savedFilters: { id: string; name: string; filter: Filter }[]; onChange: (b: Block) => void }) {
  const now = b.showTo && JSON.stringify(b.showTo.filter);
  const chosen = now ? savedFilters.find((f) => JSON.stringify(f.filter) === now) : null;
  const t = useT();
  return (
    <label className={`${label} border-t border-line pt-3`}>
      {t("Who gets this block")}
      <select
        className={inp}
        value={!b.showTo ? "" : (chosen?.id ?? "kept")}
        onChange={(e) => {
          if (e.target.value === "kept") return;
          const f = savedFilters.find((x) => x.id === e.target.value);
          onChange({ ...b, showTo: f ? { name: f.name, filter: f.filter } : undefined } as Block);
        }}
      >
        <option value="">{t("Everyone")}</option>
        {b.showTo && !chosen && <option value="kept">{t("{name} (as it was)", { name: b.showTo.name })}</option>}
        {savedFilters.map((f) => (
          <option key={f.id} value={f.id}>
            {f.name}
          </option>
        ))}
      </select>
      <span className="block text-xs font-normal text-muted">{savedFilters.length ? t("Everyone else gets the email without it.") : t("Save a filter in Audience first, for example your best customers.")}</span>
    </label>
  );
}

type Found = { id: string; name: string; price: string; image: string | null; url: string | null };
function ProductPicker({ onPick, onClose }: { onPick: (p: Found) => void; onClose: () => void }) {
  const t = useT();
  const [q, setQ] = useState("");
  const [list, setList] = useState<Found[] | null>(null);
  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => findProductsAction(q).then((r) => current && setList(r)), 200);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [q]);
  return (
    <Dialog label={t("Choose a product")} title={t("Choose a product")} onClose={onClose}>
      <input className={field} aria-label={t("Search products")} placeholder={t("Search by name")} value={q} onChange={(e) => setQ(e.target.value)} />
      {list?.length === 0 && <p className="text-[13px] text-muted">{q ? t("Nothing with that name.") : t("No products yet. Connect your shop in Settings.")}</p>}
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
  const t = useT();
  return (
    <div className="space-y-3">
      <ColorField name={t("Buttons and links")} value={value.accent} fallback={base.accent} onChange={(v) => set("accent", v)} />
      <ColorField name={t("Text")} value={value.ink} fallback={base.ink} onChange={(v) => set("ink", v)} />
      <ColorField name={t("Behind the email")} value={value.background} fallback={base.background} onChange={(v) => set("background", v)} />
      <ColorField name={t("The email itself")} value={value.surface} fallback={base.surface} onChange={(v) => set("surface", v)} />
      <label className={label}>
        {t("Letters")}
        <select className={inp} value={value.font ?? ""} onChange={(e) => set("font", e.target.value)}>
          <option value="">{t("Standard")}</option>
          <option value="sans">{t("Plain")}</option>
          <option value="serif">{t("Book")}</option>
          <option value="mono">{t("Typewriter")}</option>
        </select>
      </label>
      <label className={label}>
        {t("Corners")}
        <select className={inp} value={value.corners ?? ""} onChange={(e) => set("corners", e.target.value)}>
          <option value="">{t("Standard")}</option>
          <option value="round">{t("Round")}</option>
          <option value="square">{t("Square")}</option>
        </select>
      </label>
    </div>
  );
}
