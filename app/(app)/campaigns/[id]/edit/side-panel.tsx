"use client";

import { useT } from "@/components/i18n";
import { m } from "@/lib/i18n/translate";
import { useBuilder, type Tab } from "./builder";
import { Choices } from "./choices";

/** Beside the email: the chosen block, what can be added, and the look of it all. */
export function SidePanel({ block, look, about }: { /** On a landing page: its name, address and the like. */ about?: React.ReactNode; /** The chosen block's settings, or null. */ block: React.ReactNode; look: React.ReactNode }) {
  const t = useT();
  const { tab, setTab, add, page, selected } = useBuilder();
  const tabs: [Tab, string][] = [...(selected ? ([["block", m("This block")]] as [Tab, string][]) : []), ["blocks", m("Blocks")], ["look", m("Look")], ...(about ? ([["page", m("Page")]] as [Tab, string][]) : [])];
  return (
    <div data-builder className="rounded-2xl border border-line bg-surface">
      <div role="tablist" aria-label={t("Editing")} className="flex gap-1 border-b border-line px-3 pt-2">
        {tabs.map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`-mb-px border-b-2 px-2.5 py-2 text-[13px] font-semibold ${tab === k ? "border-blue text-ink" : "border-transparent text-muted hover:text-ink"}`}>
            {t(label)}
          </button>
        ))}
      </div>
      <div className="p-4 lg:max-h-[calc(100vh-9.5rem)] lg:overflow-y-auto">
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
