"use client";

import { useEffect, useState } from "react";
import { Monitor, Moon, Smartphone } from "lucide-react";
import type { CouponSettings } from "@/db/schema";
import type { Block } from "@/lib/email/blocks";
import type { ThemePatch } from "@/lib/email/theme";
import { previewAction } from "../../actions";
import { useFormat, useT } from "@/components/i18n";
import { m } from "@/lib/i18n/translate";

const GMAIL_LIMIT = 102 * 1024;
/** What mail apps do to an email without dark colours of its own: light becomes dark, pictures stay. */
const DARK = "<style>html{background:#fff;filter:invert(0.92) hue-rotate(180deg)}img{filter:invert(1) hue-rotate(180deg)}</style>";
const darkened = (html: string) => (/<\/head>/i.test(html) ? html.replace(/<\/head>/i, `${DARK}</head>`) : DARK + html);

export function Preview({ mode, blocks, html, previewText, subject, styles, exact, campaign }: { mode: "blocks" | "html"; blocks: Block[]; html: string; previewText: string; subject: string; styles: ThemePatch | null; /** The finished email, when it must be shown exactly as it will be sent. */ exact?: string; /** What the preview must know of the campaign: which one, and its discount code as it is set now. */ campaign?: { id: string; coupon: CouponSettings | null } }) {
  const t = useT();
  const f = useFormat();
  const [doc, setDoc] = useState(exact ?? "");
  const [size, setSize] = useState<number | null>(null);
  const [dark, setDark] = useState(false);
  const [device, setDevice] = useState<"desktop" | "phone">("desktop");
  const key = JSON.stringify({ mode, blocks, html, previewText, styles, campaign });
  useEffect(() => {
    if (exact !== undefined) return setDoc(exact);
    let stale = false;
    const timer = setTimeout(async () => {
      const out = await previewAction(JSON.parse(key));
      if (stale) return;
      setDoc(out.html);
      setSize(out.size);
    }, 300);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [key, exact]);

  return (
    <div className="flex h-full flex-col">
      <div className="mb-3 flex items-center justify-between">
        <p className="text-[13px] font-medium text-muted">{t("Preview, as Alex would see it")}</p>
        <div className="flex items-center gap-2">
        <button aria-pressed={dark} onClick={() => setDark(!dark)} className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold ${dark ? "bg-ink text-white" : "bg-mist text-muted"}`}>
          <Moon size={13} /> {t("Dark")}
        </button>
        <div className="inline-flex rounded-lg bg-mist p-0.5" role="radiogroup" aria-label={t("Preview size")}>
          {([["desktop", Monitor, m("Desktop")], ["phone", Smartphone, m("Phone##device")]] as const).map(([k, Icon, label]) => (
            <button
              key={k}
              role="radio"
              aria-checked={device === k}
              onClick={() => setDevice(k)}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold ${device === k ? "bg-surface shadow-sm" : "text-muted"}`}
            >
              <Icon size={13} /> {t(label)}
            </button>
          ))}
        </div>
        </div>
      </div>
      <div className="rounded-xl border border-line bg-surface">
        <div className="border-b border-line px-4 py-2.5 text-[13px]">
          <p className="truncate font-semibold">{subject.replace(/\{\{\s*first_name(\|[^}]*)?\s*\}\}/g, "Alex") || t("No subject yet")}</p>
          <p className="truncate text-xs text-muted">{previewText || t("No preview text")}</p>
        </div>
        <div className="flex justify-center bg-mist/60 p-3">
          <iframe
            title={t("Email preview")}
            sandbox="allow-same-origin"
            srcDoc={dark ? darkened(doc) : doc}
            className="h-[640px] rounded-md bg-white transition-[width]"
            style={{ width: device === "desktop" ? "100%" : 375, maxWidth: device === "desktop" ? 640 : 375 }}
          />
        </div>
      </div>
      {dark && <p className="mt-2 text-xs text-muted">{t("About how it looks in mail apps that turn emails dark. Each app does it a little differently, and some leave the email as it is.")}</p>}
      {size !== null && exact === undefined && doc && (
        <p className={`num mt-2 text-xs ${size > GMAIL_LIMIT ? "font-semibold text-stamp" : "text-muted"}`}>
          {size > GMAIL_LIMIT ? t("{size} KB: Gmail cuts emails off at {limit} KB. Take something out, or shorten your HTML.", { size: f.number(Math.ceil(size / 1024)), limit: 102 }) : t("{size} KB of the {limit} KB Gmail shows.", { size: f.number(Math.ceil(size / 1024)), limit: 102 })}
        </p>
      )}
    </div>
  );
}
