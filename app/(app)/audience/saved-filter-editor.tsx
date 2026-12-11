"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui";
import { FilterBuilder } from "@/components/filter-builder";
import { emptyFilter, type Filter } from "@/lib/contacts/filter-types";
import { removeFilter, saveFilter } from "./actions";
import { useT } from "@/components/i18n";

export function SavedFilterEditor({ initial, fields, trigger }: { initial?: { id: string; name: string; filter: Filter }; fields: string[]; trigger: "new" | "edit" }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(initial?.name ?? "");
  const [filter, setFilter] = useState<Filter>(initial?.filter ?? emptyFilter());
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  const save = () =>
    start(async () => {
      const r = await saveFilter({ id: initial?.id, name, filter });
      if (r && "error" in r) return setError(r.error);
      setOpen(false);
      router.refresh();
    });

  return (
    <>
      {trigger === "new" ? (
        <Button onClick={() => setOpen(true)}>
          <Plus size={15} /> {t("New filter")}
        </Button>
      ) : (
        <button onClick={() => setOpen(true)} className="text-[13px] font-semibold text-blue hover:underline">
          {t("Edit")}
        </button>
      )}
      {open && (
        <div className="fixed inset-0 z-20 grid place-items-center bg-ink/40 p-4" onClick={() => setOpen(false)}>
          <div role="dialog" aria-modal="true" aria-label={t("Saved filter")} onClick={(e) => e.stopPropagation()} className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-surface p-6 shadow-xl">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="font-display text-xl font-semibold">{initial ? t("Edit filter") : t("New filter")}</h2>
              <button aria-label={t("Close")} onClick={() => setOpen(false)} className="grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-mist">
                <X size={17} />
              </button>
            </div>
            <label className="mb-4 block">
              <span className="mb-1 block text-[13px] font-medium">{t("Name")}</span>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t("VIP customers in Ireland")} className="h-9 w-full rounded-lg border border-line px-3" />
            </label>
            <FilterBuilder value={filter} onChange={setFilter} fields={fields} />
            {error && (
              <p role="alert" className="mt-3 rounded-lg bg-stamp-soft px-3 py-2 text-[13px] text-stamp">
                {error}
              </p>
            )}
            <div className="mt-5 flex items-center justify-between">
              {initial ? (
                <button
                  onClick={() =>
                    start(async () => {
                      await removeFilter(initial.id);
                      setOpen(false);
                      router.refresh();
                    })
                  }
                  className="text-[13px] font-semibold text-stamp hover:underline"
                >
                  {t("Delete filter")}
                </button>
              ) : (
                <span />
              )}
              <div className="flex gap-2">
                <Button kind="quiet" onClick={() => setOpen(false)}>
                  {t("Cancel")}
                </Button>
                <button onClick={save} disabled={pending} className="inline-flex h-9 items-center rounded-lg bg-blue px-3.5 text-[13px] font-semibold text-white hover:bg-[#1b39c4] disabled:opacity-60">
                  {t("Save filter")}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
