import { Body, Button, Column, Container, Head, Heading, Hr, Html, Img, Link, Preview, Row, Section, Text } from "@react-email/components";
import { render } from "@react-email/render";
import type { ReactNode } from "react";
import { isHttpUrl, type Block } from "./blocks";
import type { FilledAsk, FilledOrder } from "./personal";
import type { FilledReviews } from "@/lib/reviews/email";
import { sanitizeBlockHtml, styleRich } from "./sanitize";
import { BUTTON, columnWidth, GAP, headingSize, INSIDE, shares } from "./sizes";
import { SOCIAL_NAMES } from "./social-names";
import { FONTS, resolveTheme, type Brand, type Theme, type ThemePatch } from "./theme";
import { countdownUrl } from "@/lib/countdown/link";
import { formatFor } from "@/lib/format";
import type { Locale } from "@/lib/i18n/locales";
import { answersOf } from "@/lib/surveys/types";
import { surveyTag } from "./survey-links";
import { stars } from "@/lib/reviews/types";
import { m, makeT, type T } from "@/lib/i18n/translate";
import { CUSTOMER_CATALOGS } from "@/messages";

/** Turns "[label](url)" into links (http and https only) and single newlines into line breaks. */
function inline(text: string, accent: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /\[([^\]]+)\]\(([^)\s]+)\)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  const pushText = (t: string) =>
    t.split("\n").forEach((line, i) => {
      if (i) out.push(<br key={`br${out.length}`} />);
      if (line) out.push(line);
    });
  while ((m = re.exec(text))) {
    pushText(text.slice(last, m.index));
    if (isHttpUrl(m[2])) out.push(<Link key={`a${out.length}`} href={m[2]} style={{ color: accent }}>{m[1]}</Link>);
    else pushText(m[1]);
    last = m.index + m[0].length;
  }
  pushText(text.slice(last));
  return out;
}

const STAR = "#e8a317";
/** Where a discount code goes. */
const CODE = "{{coupon}}";
const spacer = { s: 12, m: 24, l: 48 };

/** Where pictures we draw are, and how the reader writes dates. */
type Place = { base: string; zone: string; locale: Locale };
type Shown = { b: Block; t: Theme; width: number; words: T; place: Place };

/** `width` is the room this block has, in pixels. */
function BlockView({ b, t, width, words, place }: Shown) {
  const ink = b.style?.color ?? t.ink;
  const r = t.corners === "square" ? 0 : 8;
  const align = b.style?.align;
  switch (b.type) {
    case "heading": {
      const [letters, line] = headingSize(b.size, width);
      return <Heading as="h1" style={{ color: ink, fontSize: letters, lineHeight: `${line}px`, margin: "0 0 16px", textAlign: b.align }}>{b.text}</Heading>;
    }
    case "text":
      if (b.html !== undefined) return <div dangerouslySetInnerHTML={{ __html: styleRich(b.html, { color: ink, accent: t.accent, align }) }} />;
      return (
        <>
          {b.text.split(/\n\s*\n/).map((p, i) => (
            <Text key={i} style={{ color: ink, fontSize: 16, lineHeight: "26px", margin: "0 0 16px", ...(align ? { textAlign: align } : {}) }}>{inline(p, t.accent)}</Text>
          ))}
        </>
      );
    case "image": {
      const w = Math.round((width * (b.width ?? 100)) / 100);
      const side = b.width && align !== "left" ? (align === "right" ? { marginLeft: "auto" } : { margin: "0 auto" }) : {};
      const img = <Img src={b.src} alt={b.alt} width={String(w)} style={{ maxWidth: "100%", height: "auto", borderRadius: r, display: "block", ...side }} />;
      return <Section style={{ margin: "0 0 16px" }}>{b.href ? <Link href={b.href}>{img}</Link> : img}</Section>;
    }
    case "button":
      return (
        <Section style={{ margin: "8px 0 24px", textAlign: align ?? "center" }}>
          <Button href={b.href} style={{ background: b.style?.background ?? t.accent, color: b.style?.color ?? "#ffffff", borderRadius: r, ...BUTTON[b.size ?? "m"], fontWeight: 600, ...(b.wide ? { display: "block", width: "100%", boxSizing: "border-box", textAlign: "center" } : {}) }}>{b.label}</Button>
        </Section>
      );
    case "divider":
      return <Hr style={{ borderColor: b.style?.color ?? "#e2e7ee", margin: "24px 0" }} />;
    case "spacer":
      return <Section style={{ height: spacer[b.size] }}>{"\u00a0"}</Section>;
    case "product":
      return (
        <Section style={{ margin: "0 0 24px", textAlign: align ?? "center" }}>
          {b.image && <Link href={b.href}><Img src={b.image} alt={b.name} width={String(Math.min(width, 320))} style={{ maxWidth: "100%", height: "auto", borderRadius: r, display: "block", margin: "0 auto 12px" }} /></Link>}
          <Text style={{ color: ink, fontSize: 16, lineHeight: "24px", fontWeight: 600, margin: "0 0 4px" }}>{b.name}</Text>
          {b.price && <Text style={{ color: ink, fontSize: 16, lineHeight: "24px", margin: "0 0 12px" }}>{b.price}</Text>}
          {b.label && <Button href={b.href} style={{ background: t.accent, color: "#ffffff", borderRadius: r, padding: "10px 18px", fontSize: 15, fontWeight: 600 }}>{b.label}</Button>}
        </Section>
      );
    case "social":
      return (
        <Section style={{ margin: "8px 0 16px", textAlign: align ?? "center" }}>
          {b.links.map((l, i) => <Link key={i} href={l.url} style={{ color: t.accent, fontSize: 14, margin: "0 8px" }}>{words(SOCIAL_NAMES[l.network])}</Link>)}
        </Section>
      );
    case "products":
      return null; // replaced by real products before this (lib/email/personal.ts)
    case "order": {
      const o = (b as FilledOrder).order;
      if (!o) return null; // filled in before this (lib/email/personal.ts)
      const cell = { color: ink, fontSize: 15, lineHeight: "22px", padding: "10px 0", borderBottom: "1px solid #e2e7ee", verticalAlign: "middle" } as const;
      const pictures = b.pictures && o.lines.some((l) => l.image);
      return (
        <table role="presentation" width="100%" cellPadding={0} cellSpacing={0} style={{ width: "100%", borderCollapse: "collapse", margin: "0 0 24px" }}>
          <tbody>
            {o.lines.map((l, i) => (
              <tr key={i}>
                {pictures && <td width="64" style={{ ...cell, width: 64, paddingRight: 12 }}>{l.image ? <Img src={l.image} alt="" width="52" style={{ width: 52, height: "auto", borderRadius: r, display: "block" }} /> : null}</td>}
                <td style={cell}>{l.url ? <Link href={l.url} style={{ color: ink }}>{l.name}</Link> : l.name}<br /><span style={{ color: "#6b7689", fontSize: 13 }}>{`${l.quantity} × `}</span></td>
                <td align="right" style={{ ...cell, textAlign: "right", whiteSpace: "nowrap" }}>{l.price}</td>
              </tr>
            ))}
            <tr>
              <td colSpan={pictures ? 2 : 1} style={{ ...cell, borderBottom: "none", fontWeight: 600 }}>{words(m("Total"))}</td>
              <td align="right" style={{ ...cell, borderBottom: "none", fontWeight: 600, textAlign: "right", whiteSpace: "nowrap" }}>{o.total}</td>
            </tr>
          </tbody>
        </table>
      );
    }
    case "ask_review": {
      const items = (b as FilledAsk).items;
      if (!items?.length) return null; // filled in before this (lib/email/personal.ts)
      // The page is each person's own: the address is put in with the other personal fields, after links are counted.
      const page = (product: string) => `{{review_url}}?p=${encodeURIComponent(product)}`;
      return (
        <>
          {items.map((i) => (
            <Section key={i.product} style={{ margin: "0 0 24px", textAlign: align ?? "center" }}>
              {b.pictures && i.image && <Link href={page(i.product)}><Img src={i.image} alt="" width="140" style={{ width: 140, maxWidth: "100%", height: "auto", borderRadius: r, display: "block", margin: align === "left" ? "0 0 8px" : align === "right" ? "0 0 8px auto" : "0 auto 8px" }} /></Link>}
              <Text style={{ fontSize: 16, lineHeight: "24px", fontWeight: 600, margin: "0 0 2px" }}><Link href={page(i.product)} style={{ color: ink, textDecoration: "none" }}>{i.name}</Link></Text>
              <Text style={{ fontSize: 34, lineHeight: "42px", margin: 0 }}>
                {[1, 2, 3, 4, 5].map((n) => <Link key={n} href={`${page(i.product)}&stars=${n}`} title={words(m("{n, plural, one {# star} other {# stars}}"), { n })} style={{ color: STAR, textDecoration: "none", padding: "0 4px" }}>★</Link>)}
              </Text>
            </Section>
          ))}
        </>
      );
    }
    case "reviews": {
      const items = (b as FilledReviews).items;
      if (!items?.length) return null; // filled in before this (lib/reviews/email.ts)
      return (
        <>
          {items.map((i) => (
            <Section key={i.id} style={{ margin: "0 0 24px", textAlign: align ?? "center" }}>
              {b.pictures && i.image && <Img src={i.image} alt="" width="140" style={{ width: 140, maxWidth: "100%", height: "auto", borderRadius: r, display: "block", margin: align === "left" ? "0 0 8px" : align === "right" ? "0 0 8px auto" : "0 auto 8px" }} />}
              <Text title={words(m("{n} of 5 stars"), { n: i.rating })} style={{ color: STAR, fontSize: 22, lineHeight: "28px", margin: "0 0 4px" }}>{stars(i.rating)}</Text>
              {i.title && <Text style={{ color: ink, fontSize: 16, lineHeight: "24px", fontWeight: 600, margin: "0 0 4px" }}>{i.title}</Text>}
              {i.text && <Text style={{ color: ink, fontSize: 16, lineHeight: "24px", margin: "0 0 6px" }}>{i.text.split("\n").flatMap((l, n) => (n ? [<br key={n} />, l] : [l]))}</Text>}
              <Text style={{ color: ink, fontSize: 14, lineHeight: "20px", margin: 0 }}>{i.author ? `${i.author}, ` : ""}{i.url ? <Link href={i.url} style={{ color: t.accent }}>{i.product}</Link> : i.product}</Text>
            </Section>
          ))}
        </>
      );
    }
    case "survey": {
      const link = (n: number) => surveyTag(b, n);
      const answers = answersOf(b);
      const side = align === "left" ? {} : align === "right" ? { marginLeft: "auto" } : { margin: "0 auto" };
      return (
        <Section style={{ margin: "0 0 24px", textAlign: align ?? "center" }}>
          <Text style={{ color: ink, fontSize: 18, lineHeight: "26px", fontWeight: 600, margin: "0 0 12px" }}>{b.question}</Text>
          {b.kind === "stars" && <Text style={{ fontSize: 34, lineHeight: "42px", margin: 0 }}>{answers.map(({ n }) => <Link key={n} href={link(n)} title={words(m("{n, plural, one {# star} other {# stars}}"), { n })} style={{ color: STAR, textDecoration: "none", padding: "0 4px" }}>★</Link>)}</Text>}
          {b.kind === "choice" && answers.map(({ n, label }) => <Link key={n} href={link(n)} style={{ display: "block", maxWidth: 360, ...side, marginBottom: 8, padding: "11px 16px", border: `1px solid ${t.accent}`, borderRadius: r, color: t.accent, fontSize: 16, lineHeight: "22px", fontWeight: 600, textAlign: "center", textDecoration: "none" }}>{label}</Link>)}
          {b.kind === "nps" && (
            <table role="presentation" width="100%" cellPadding={0} cellSpacing={0} style={{ width: "100%", maxWidth: 484, ...side, borderCollapse: "collapse", tableLayout: "fixed" }}>
              <tbody>
                <tr>
                  {answers.map(({ n, label }) => (
                    <td key={n} style={{ padding: "0 1px" }}>
                      <Link href={link(n)} style={{ display: "block", padding: "11px 0", background: t.accent, borderRadius: t.corners === "square" ? 0 : 4, color: "#ffffff", fontSize: 15, lineHeight: "20px", fontWeight: 600, textAlign: "center", textDecoration: "none" }}>{label}</Link>
                    </td>
                  ))}
                </tr>
                <tr>
                  <td colSpan={5} style={{ color: ink, fontSize: 13, lineHeight: "20px", paddingTop: 6, textAlign: "left" }}>{words(m("Not at all"))}</td>
                  <td colSpan={6} style={{ color: ink, fontSize: 13, lineHeight: "20px", paddingTop: 6, textAlign: "right" }}>{words(m("Very much"))}</td>
                </tr>
              </tbody>
            </table>
          )}
        </Section>
      );
    }
    case "form":
      // The site script puts the form in, on the page it is for (lib/pages/render.ts).
      return <div data-inboxmill-form={b.form} style={{ maxWidth: 480, margin: "0 auto 24px" }} />;
    case "coupon":
      return (
        <Section style={{ margin: "0 0 24px", padding: "18px 16px", border: `2px dashed ${ink}`, borderRadius: r, textAlign: align ?? "center" }}>
          {b.text && <Text style={{ color: ink, fontSize: 15, lineHeight: "22px", margin: "0 0 6px" }}>{b.text}</Text>}
          <Text style={{ color: ink, fontSize: 24, lineHeight: "32px", fontWeight: 700, letterSpacing: 1, fontFamily: FONTS.mono, margin: 0 }}>{CODE}</Text>
          <Text data-ends="" style={{ color: ink, fontSize: 13, lineHeight: "20px", margin: "6px 0 0" }}>{words(m("Valid until {when}"), { when: "{{coupon_expires}}" })}</Text>
        </Section>
      );
    case "countdown": {
      if (b.ends !== "date" || !b.at) return null; // made into a date before this (lib/email/personal.ts)
      const at = new Date(b.at);
      const when = formatFor(place.locale).dateWith(at, { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: place.zone });
      const w = Math.min(width, 320);
      const side = align === "left" ? {} : align === "right" ? { marginLeft: "auto" } : { margin: "0 auto" };
      return (
        <Section style={{ margin: "0 0 16px" }}>
          <Img src={countdownUrl(place.base, { at, background: b.style?.background ?? t.surface, ink, locale: place.locale })} alt={words(m("Ends {when}"), { when })} width={String(w)} style={{ width: w, maxWidth: "100%", height: "auto", display: "block", color: ink, fontSize: 15, ...side }} />
        </Section>
      );
    }
    case "html":
      return <div dangerouslySetInnerHTML={{ __html: sanitizeBlockHtml(b.html) }} />;
    case "columns": {
      const n = b.columns.length;
      const share = shares(b);
      return (
        <Section style={{ margin: "0 0 8px" }}>
          <Row>
            {b.columns.map((c, i) => (
              <Column key={i} className="im-col" style={{ width: `${(100 * share[i]).toFixed(2)}%`, verticalAlign: "top", paddingLeft: i ? GAP : 0, paddingRight: i < n - 1 ? GAP : 0 }}>
                {c.map((x) => <Framed key={x.id} b={x} t={t} width={columnWidth(width, share[i])} words={words} place={place} />)}
              </Column>
            ))}
          </Row>
        </Section>
      );
    }
  }
}

/** Puts the columns of a columns block under each other on narrow screens. */
const STACK_COLUMNS = "@media (max-width:480px){.im-col{display:block!important;width:100%!important;padding-left:0!important;padding-right:0!important}}";

const PAD = { s: 8, m: 16, l: 32 };
/** A block on its own background, when it has one. */
function Framed({ b, t, width, words, place }: Shown) {
  if (b.type === "image" && !b.src) return null;
  const view = <BlockView b={b} t={t} width={width} words={words} place={place} />;
  const background = b.type === "button" ? undefined : b.style?.background;
  const pad = b.style?.pad ? PAD[b.style.pad] : background ? PAD.m : 0;
  if (!background && !pad) return view;
  return <Section style={{ ...(background ? { background, borderRadius: t.corners === "square" ? 0 : 8 } : {}), padding: pad, margin: "0 0 16px" }}>{view}</Section>;
}

/** Renders blocks to a complete 600px-wide HTML email. `locale`: the customer language (`await customerLocale()`, once per campaign), English when left out. */
export async function renderBlocks(blocks: Block[], opts: { previewText?: string; styles?: ThemePatch | null; brand?: Brand; locale?: Locale; /** The workspace's address, for pictures we draw. */ base?: string; /** The shop's time zone, for dates. */ zone?: string }): Promise<string> {
  const t = resolveTheme(opts.brand?.theme, opts.styles);
  const locale = opts.locale ?? "en";
  // The few words the email itself adds (the name of a "Website" link). What the owner wrote stays as it is.
  const words = makeT(locale, locale === "en" ? {} : CUSTOMER_CATALOGS[locale]);
  const place = { base: opts.base ?? "", zone: opts.zone ?? "UTC", locale };
  return render(
    <Html lang={locale}>
      <Head>{blocks.some((b) => b.type === "columns") ? <style>{STACK_COLUMNS}</style> : null}</Head>
      {opts.previewText ? <Preview>{opts.previewText}</Preview> : null}
      <Body style={{ background: t.background, margin: 0, padding: "24px 0", fontFamily: FONTS[t.font] }}>
        <Container style={{ maxWidth: 600, background: t.surface, borderRadius: t.corners === "square" ? 0 : 12, padding: 24 }}>
          {opts.brand?.logo ? <Img src={opts.brand.logo} alt="" height="48" style={{ height: 48, maxWidth: "100%", margin: "0 auto 24px", display: "block" }} /> : null}
          {blocks.map((b) => <Framed key={b.id} b={b} t={t} width={INSIDE} words={words} place={place} />)}
        </Container>
        {opts.brand?.footer ? <Text style={{ maxWidth: 600, margin: "16px auto 0", color: "#6b7689", fontSize: 12, lineHeight: "18px", textAlign: "center", whiteSpace: "pre-line" }}>{opts.brand.footer.split("\n").flatMap((l, i) => (i ? [<br key={i} />, l] : [l]))}</Text> : null}
      </Body>
    </Html>,
  );
}

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " ", apos: "'" };

/** Plain-text version of an HTML email; links become "label (url)". */
export function htmlToText(html: string): string {
  return html
    .replace(/<(head|style|script|title)[\s\S]*?<\/\1>/gi, "")
    .replace(/<div[^>]*display:\s*none[\s\S]*?<\/div>/gi, "") // preview text
    .replace(/<a\s[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href: string, label: string) => {
      const l = label.replace(/<[^>]+>/g, "").trim();
      if (!/^https?:/i.test(href)) return l;
      if (l === "★" && !href.includes("/q/")) return ""; // one of five stars to click: the name above them has the same address
      return l && l !== href ? `${l} (${href})` : href;
    })
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|h[1-6]|div|tr|li|table|section)>/gi, "\n\n")
    .replace(/<hr[^>]*>/gi, "\n---\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(#?\w+);/g, (m, e: string) => entities[e] ?? (e.startsWith("#") ? String.fromCharCode(Number(e.slice(1))) : m))
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
