import { Body, Button, Container, Head, Heading, Hr, Html, Img, Link, Preview, Section, Text } from "@react-email/components";
import { render } from "@react-email/render";
import type { ReactNode } from "react";
import { isHttpUrl, type Block } from "./blocks";

const ink = "#14213d";
const blue = "#2347e6";
const font = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif";

/** Turns "[label](url)" into links (http and https only) and single newlines into line breaks. */
function inline(text: string): ReactNode[] {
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
    if (isHttpUrl(m[2])) out.push(<Link key={`a${out.length}`} href={m[2]} style={{ color: blue }}>{m[1]}</Link>);
    else pushText(m[1]);
    last = m.index + m[0].length;
  }
  pushText(text.slice(last));
  return out;
}

const spacer = { s: 12, m: 24, l: 48 };

function BlockView({ b }: { b: Block }) {
  switch (b.type) {
    case "heading":
      return <Heading as="h1" style={{ color: ink, fontSize: 26, lineHeight: "32px", margin: "0 0 16px", textAlign: b.align }}>{b.text}</Heading>;
    case "text":
      return (
        <>
          {b.text.split(/\n\s*\n/).map((p, i) => (
            <Text key={i} style={{ color: ink, fontSize: 16, lineHeight: "26px", margin: "0 0 16px" }}>{inline(p)}</Text>
          ))}
        </>
      );
    case "image": {
      const img = <Img src={b.src} alt={b.alt} width="552" style={{ maxWidth: "100%", height: "auto", borderRadius: 8, display: "block" }} />;
      return <Section style={{ margin: "0 0 16px" }}>{b.href ? <Link href={b.href}>{img}</Link> : img}</Section>;
    }
    case "button":
      return (
        <Section style={{ margin: "8px 0 24px", textAlign: "center" }}>
          <Button href={b.href} style={{ background: blue, color: "#ffffff", borderRadius: 8, padding: "12px 22px", fontSize: 16, fontWeight: 600 }}>{b.label}</Button>
        </Section>
      );
    case "divider":
      return <Hr style={{ borderColor: "#e2e7ee", margin: "24px 0" }} />;
    case "spacer":
      return <Section style={{ height: spacer[b.size] }}>&nbsp;</Section>;
  }
}

/** Renders blocks to a complete 600px-wide HTML email. */
export async function renderBlocks(blocks: Block[], opts: { previewText?: string }): Promise<string> {
  return render(
    <Html lang="en">
      <Head />
      {opts.previewText ? <Preview>{opts.previewText}</Preview> : null}
      <Body style={{ background: "#f3f5f8", margin: 0, padding: "24px 0", fontFamily: font }}>
        <Container width={600} style={{ maxWidth: 600, background: "#ffffff", borderRadius: 12, padding: 24 }}>
          {blocks.map((b) => <BlockView key={b.id} b={b} />)}
        </Container>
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
