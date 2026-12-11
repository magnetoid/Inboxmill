"use client";

import { useT } from "@/components/i18n";

/** Shown when an action fails on the server, for example when a role may not do it. */
export default function AppError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useT();
  return (
    <div className="mx-auto max-w-md py-16 text-center">
      <h1 className="font-display text-xl font-semibold">{t("That did not work")}</h1>
      <p className="mt-2 text-[13.5px] text-muted">{t("Something went wrong, or your role cannot do this. Owners and admins can do everything; editors cannot send or change settings; viewers can only look.")}</p>
      <button type="button" onClick={reset} className="mt-5 inline-flex h-9 items-center rounded-lg bg-blue px-3.5 text-[13px] font-semibold text-white hover:bg-[#1b39c4]">
        {t("Try again")}
      </button>
    </div>
  );
}
