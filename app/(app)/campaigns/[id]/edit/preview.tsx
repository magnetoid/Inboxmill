"use client";

import { useEffect, useState } from "react";
import { Monitor, Smartphone } from "lucide-react";
import type { Block } from "@/lib/email/blocks";
import type { ThemePatch } from "@/lib/email/theme";
import { previewAction } from "../../actions";
import { useT } from "@/components/i18n";
import { m } from "@/lib/i18n/translate";

export function Preview({ mode, blocks, html, previewText, subject, styles, exact }: { mode: "blocks" | "html"; blocks: Block[]; html: string; previewText: string; subject: string; styles: ThemePatch | null; /** The finished email, when it must be shown exactly as it will be sent. */ exact?: string }) {
  const t = useT();
  const [doc, setDoc] = useState(exact ?? "");
  const [device, setDevice] = useState<"desktop" | "phone">("desktop");
  const key = JSON.stringify({ mode, blocks, html, previewText, styles });
  useEffect(() => {
    if (exact !== undefined) return setDoc(exact);
    let stale = false;
    const timer = setTimeout(async () => {
      const out = await previewAction(JSON.parse(key));
      if (!stale) setDoc(out);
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
        <div className="inline-flex rounded-lg bg-mist p-0.5" role="radiogroup" aria-label={t("Preview size")}>
          {([["desktop", Monitor, m("Desktop")], ["phone", Smartphone, m("Phone")]] as const).map(([k, Icon, label]) => (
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
      <div className="rounded-xl border border-line bg-surface">
        <div className="border-b border-line px-4 py-2.5 text-[13px]">
          <p className="truncate font-semibold">{subject.replace(/\{\{\s*first_name(\|[^}]*)?\s*\}\}/g, "Alex") || t("No subject yet")}</p>
          <p className="truncate text-xs text-muted">{previewText || t("No preview text")}</p>
        </div>
        <div className="flex justify-center bg-mist/60 p-3">
          <iframe
            title={t("Email preview")}
            sandbox="allow-same-origin"
            srcDoc={doc}
            className="h-[640px] rounded-md bg-white transition-[width]"
            style={{ width: device === "desktop" ? "100%" : 375, maxWidth: device === "desktop" ? 640 : 375 }}
          />
        </div>
      </div>
    </div>
  );
}
