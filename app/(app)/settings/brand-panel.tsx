"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { MediaPicker } from "@/components/media-picker";
import { resolveTheme, type Brand } from "@/lib/email/theme";
import { ThemeFields } from "../campaigns/[id]/edit/inspector";
import { Dialog } from "../forms/forms-client";
import { primary, quiet } from "../forms/styles";
import { saveBrandAction } from "./brand-actions";
import { useT } from "@/components/i18n";

export function BrandPanel({ brand }: { brand: Brand }) {
  const t = useT();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const [v, setV] = useState(brand);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const theme = resolveTheme(brand.theme);
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 p-5">
      <div className="flex items-center gap-3 text-[13.5px]">
        {brand.logo && <img src={brand.logo} alt={t("Your logo")} className="h-8 max-w-32 object-contain" />}
        <span className="flex gap-1" aria-hidden>
          {[theme.accent, theme.ink, theme.background].map((c) => (
            <span key={c} className="h-6 w-6 rounded-full border border-line" style={{ background: c }} />
          ))}
        </span>
        <span className="text-muted">{brand.footer ? t("Used in every email you design here.") : t("Add your business name and postal address: campaigns are not sent without them.")}</span>
      </div>
      <button className={quiet} onClick={() => (setV(brand), setOpen(true))}>
        {t("Change the brand")}
      </button>
      {open && (
        <Dialog label={t("Brand")} title={t("Brand")} onClose={() => setOpen(false)} unsaved={JSON.stringify(v) !== JSON.stringify(brand)}>
          <ThemeFields value={v.theme} base={resolveTheme()} onChange={(theme) => setV({ ...v, theme })} />
          <div className="flex items-center gap-3">
            {v.logo && <img src={v.logo} alt="" className="h-10 max-w-40 object-contain" />}
            <button type="button" className={quiet} onClick={() => setPicking(true)}>
              {t("Choose a logo")}
            </button>
            {v.logo && (
              <button type="button" className={quiet} onClick={() => setV({ ...v, logo: "" })}>
                {t("Remove")}
              </button>
            )}
          </div>
          <label className="block text-[13px] font-medium">
            {t("Business name and address")}
            <textarea rows={3} maxLength={1000} className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px]" value={v.footer} onChange={(e) => setV({ ...v, footer: e.target.value })} />
            <span className="block text-xs font-normal text-muted">{t("Under every email. Campaigns are not sent without it.")}</span>
          </label>
          <button
            className={primary}
            disabled={pending}
            onClick={() =>
              start(async () => {
                const r = await saveBrandAction(v);
                if ("error" in r) return setError(t(r.error));
                setOpen(false);
                router.refresh();
              })
            }
          >
            {t("Save")}
          </button>
          {error && <p role="alert" className="text-[13px] text-stamp">{error}</p>}
        </Dialog>
      )}
      {picking && <MediaPicker imagesOnly onClose={() => setPicking(false)} onPick={(m) => (setV({ ...v, logo: m.url }), setPicking(false))} />}
    </div>
  );
}
