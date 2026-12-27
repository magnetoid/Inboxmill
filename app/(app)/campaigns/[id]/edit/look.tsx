"use client";

// How blocks look in the editor. The exact email is in the preview.
import { Image as ImageIcon } from "lucide-react";
import { stars } from "@/lib/reviews/types";
import { SAMPLE_COUPON } from "@/lib/email/merge";
import { SAMPLE_ORDER } from "@/lib/email/order";
import { BUTTON, columnWidth, headingSize, INSIDE, shares, type Size } from "@/lib/email/sizes";
import { SOCIAL_NAMES } from "@/lib/email/social-names";
import { FONTS, type Theme } from "@/lib/email/theme";
import type { Block } from "@/lib/email/blocks";
import { answersOf } from "@/lib/surveys/types";
import { m } from "@/lib/i18n/translate";
import { useT } from "@/components/i18n";
import { putIn, SOURCES } from "./blank";
import { Chipped } from "./chipped";
import { usePageForms } from "./page-context";
import { justMoved, RichText, textToHtml } from "./rich-text";

export type Track = (insert: (tag: string) => void) => void;
export type TrackBlock = (id: string, add: (b: Block, tag: string) => Block) => void;

const PAD = { s: 8, m: 16, l: 32 };
/** The grid of a columns block, with its wide side. */
export const tracks = (b: Extract<Block, { type: "columns" }>) => shares(b).map((s) => `minmax(0, ${Number((s * 6).toFixed(2))}fr)`).join(" ");
/** The columns block's own background and space, as the email draws it. */
export const frameOf = (b: Block, theme: Theme): React.CSSProperties => {
  const background = b.style?.background;
  return { background, padding: b.style?.pad ? PAD[b.style.pad] : background ? PAD.m : 0, borderRadius: background && theme.corners !== "square" ? 8 : 0 };
};

/** Ready to write in, with the cursor after the last word. */
const atEnd = (el: HTMLInputElement | null) => {
  if (!el || justMoved()) return;
  el.focus({ preventScroll: true });
  el.setSelectionRange(el.value.length, el.value.length);
};

/** An email in small, drawn from its blocks. `base`: how wide the email is before it is made small. */
export function Mini({ blocks, theme, width, height, base = 600 }: { blocks: Block[]; theme: Theme; width: number; height: number; base?: number }) {
  const inside = base - 48;
  return (
    <span aria-hidden className="relative block overflow-hidden" style={{ width, height, background: theme.surface }}>
      <div className="pointer-events-none absolute left-0 top-0 p-6 text-left" style={{ width: base, transform: `scale(${width / base})`, transformOrigin: "0 0", background: theme.surface, fontFamily: FONTS[theme.font] }}>
        {blocks.map((b) =>
          b.type === "columns" ? (
            <div key={b.id} className="mb-2 grid gap-6" style={{ gridTemplateColumns: tracks(b), ...frameOf(b, theme) }}>
              {b.columns.map((c, i) => (
                <div key={i}>{c.map((x) => <Look key={x.id} b={x} t={theme} width={columnWidth(inside, shares(b)[i])} still />)}</div>
              ))}
            </div>
          ) : (
            <Look key={b.id} b={b} t={theme} width={Math.min(inside, INSIDE)} still />
          ),
        )}
      </div>
    </span>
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
export function Look({ b, t: theme, width, editing = false, still = false, onChange = () => {}, track = () => {}, trackBlock = () => {}, onPicture }: { b: Exclude<Block, { type: "columns" }>; t: Theme; /** The room it has in the email, in pixels. */ width: number; editing?: boolean; /** In a small picture of an email: nothing to write in or click. */ still?: boolean; onChange?: (b: Block) => void; track?: Track; trackBlock?: TrackBlock; /** A click on an empty picture. */ onPicture?: () => void }) {
  const t = useT();
  const small = width < 300;
  const forms = usePageForms();
  const color = b.style?.color ?? theme.ink;
  const r = theme.corners === "square" ? 0 : 8;
  const background = b.type === "button" ? undefined : b.style?.background;
  const pad = b.style?.pad ? PAD[b.style.pad] : background ? 16 : 0;
  const centre = b.style?.align ?? "center";
  const pill = (label: React.ReactNode, bg: string, fg: string, size: Size = "m", wide = false) => <span style={{ display: wide ? "block" : "inline-block", textAlign: "center", background: bg, color: fg, borderRadius: r, ...BUTTON[size], fontWeight: 600 }}>{label}</span>;
  const empty = (words: string) => (
    <span className="grid h-32 place-items-center rounded-md bg-mist text-[13px] text-muted">
      <span className="flex items-center gap-2"><ImageIcon size={16} /> {words}</span>
    </span>
  );
  const view = () => {
    switch (b.type) {
      case "heading": {
        const [letters, line] = headingSize(b.size, width);
        const look = { color, fontSize: letters, lineHeight: `${line}px`, fontWeight: 700, textAlign: b.align, width: "100%", marginBottom: 16, background: "transparent" } as const;
        return editing ? (
          <input
            aria-label={t("Heading")}
            ref={atEnd}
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
        if (still)
          return (
            <div style={{ color, fontSize: 16, lineHeight: "26px", textAlign: b.style?.align }}>
              {b.text.split(/\n\s*\n/).map((p, i) => <p key={i} className="mb-4 whitespace-pre-line"><Chipped text={p} /></p>)}
            </div>
          );
        const html = b.html ?? textToHtml(b.text);
        const bare = !html.replace(/<[^>]+>/g, "").trim();
        return (
          <div style={{ color, fontSize: 16, lineHeight: "26px", textAlign: b.style?.align, "--rich-link": theme.accent } as React.CSSProperties}>
            {editing ? <RichText html={html} onChange={(h, words) => onChange({ ...b, text: words.slice(0, 20_000), html: h })} onActive={track} /> : bare ? <p className="opacity-40">{t("Text")}</p> : <RichText.View html={html} />}
          </div>
        );
      }
      case "image":
        if (!b.src)
          return still ? (
            <span className="mb-4 grid place-items-center bg-[#dfe5ee] text-[#8a96a8]" style={{ height: width * 0.5, borderRadius: r }}><ImageIcon size={small ? 28 : 44} /></span>
          ) : (
            <button type="button" onClick={onPicture} className="mb-4 grid min-h-32 w-full place-items-center rounded-md border border-dashed border-[#b9c3d1] bg-mist p-3 font-sans text-[13px] text-muted hover:border-blue hover:text-blue">
              <span className="flex flex-col items-center gap-1.5 text-center"><ImageIcon size={20} /> {t("Drop a picture here, or click to choose one")}</span>
            </button>
          );
        return <img src={b.src} alt={b.alt} style={{ marginBottom: 16, width: `${b.width ?? 100}%`, borderRadius: r, display: "block", marginLeft: b.style?.align === "left" ? 0 : "auto", marginRight: b.style?.align === "right" ? 0 : "auto" }} />;
      case "button":
        return <div style={{ textAlign: centre, margin: "8px 0 24px" }}>{pill(b.label ? <Chipped text={b.label} /> : t("Button"), b.style?.background ?? theme.accent, b.style?.color ?? "#ffffff", b.size, b.wide)}</div>;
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
