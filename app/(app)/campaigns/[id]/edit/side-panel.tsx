"use client";

import { useEffect } from "react";
import { X } from "lucide-react";
import { useT } from "@/components/i18n";
import { m } from "@/lib/i18n/translate";
import { useBuilder, type Tab } from "./builder";
import { Choices } from "./choices";

/** Beside the email: the chosen block, what can be added, and the look of it all. */
export function SidePanel({ block, look, about }: { /** On a landing page: its name, address and the like. */ about?: React.ReactNode; /** The chosen block's settings, or null. */ block: React.ReactNode; look: React.ReactNode }) {
  const t = useT();
  const { tab, setTab, add, page, selected, sheet, closeSheet } = useBuilder();
  // Gone for the preview, it does not come back over the email by itself.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => () => closeSheet(true), []);
  const tabs: [Tab, string][] = [...(selected ? ([["block", m("This block")]] as [Tab, string][]) : []), ["blocks", m("Blocks")], ["look", m("Look")], ...(about ? ([["page", m("Page")]] as [Tab, string][]) : [])];
  return (
    <div
      data-builder
      {...(sheet && { "data-edit-sheet": true, role: "group", "aria-label": t("Edit this block"), tabIndex: -1 })}
      className={`rounded-2xl border border-line bg-surface ${sheet ? "max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:z-30 max-lg:flex max-lg:max-h-[55dvh] max-lg:flex-col max-lg:rounded-b-none max-lg:shadow-[0_-8px_30px_rgba(20,33,61,0.18)] max-lg:outline-none md:max-lg:left-auto md:max-lg:right-6 md:max-lg:w-[400px]" : ""}`}
    >
      {sheet && (
        <button type="button" aria-label={t("Close")} onClick={() => closeSheet()} className="absolute right-1 top-0 grid h-11 w-11 place-items-center rounded-lg text-muted hover:text-ink lg:hidden">
          <X size={18} />
        </button>
      )}
      <div role="tablist" aria-label={t("Editing")} className={`flex gap-1 border-b border-line px-3 pt-2 ${sheet ? "max-lg:shrink-0 max-lg:pr-12" : ""}`}>
        {tabs.map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`-mb-px border-b-2 px-2.5 py-2 text-[13px] font-semibold ${tab === k ? "border-blue text-ink" : "border-transparent text-muted hover:text-ink"}`}>
            {t(label)}
          </button>
        ))}
      </div>
      <div className={`p-4 ${sheet ? "max-lg:min-h-0 max-lg:overflow-y-auto max-lg:overscroll-contain max-lg:pb-[calc(1rem+env(safe-area-inset-bottom))]" : ""} lg:max-h-[calc(100vh-9.5rem)] lg:overflow-y-auto`}>
        {tab === "block" ? (
          block
        ) : tab === "look" ? (
          look
        ) : tab === "page" ? (
          about
        ) : (
          <section aria-label={t("Add a block")}>
            <p className="mb-3 text-xs text-muted">{page ? t("Drag one into the page, or click: it goes after the chosen block, or at the end.") : t("Drag one into the email, or click: it goes after the chosen block, or at the end.")}</p>
            <Choices drag onPick={(k) => add(k)} />
          </section>
        )}
      </div>
    </div>
  );
}
