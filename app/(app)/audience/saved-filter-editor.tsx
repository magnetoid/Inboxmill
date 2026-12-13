"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Plus, Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui";
import { FilterBuilder } from "@/components/filter-builder";
import { emptyFilter, type Filter } from "@/lib/contacts/filter-types";
import { describeToFilter, removeFilter, saveFilter } from "./actions";
import { useT } from "@/components/i18n";
import { useCan } from "@/components/role";

/** The owner says who they want, and Janus fills in the conditions below. The owner reads them before anything is saved. */
function FromWords({ janus, onFilter }: { janus: boolean; onFilter: (f: Filter, words: string) => void }) {
  const t = useT();
  const [words, setWords] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState(false);
  const [pending, start] = useTransition();
  const make = () =>
    start(async () => {
      setError(null);
      setMade(false);
      const r = await describeToFilter(words);
      if (!r.ok) return setError(r.error);
      onFilter(r.filter, words.trim());
      setMade(true);
    });
  return (
    <div className="mb-4 rounded-xl bg-mist/60 p-4">
      <label className="block">
        <span className="mb-1 flex items-center gap-1.5 text-[13px] font-medium">
          <Sparkles size={14} className="text-blue" /> {t("Describe who you want")}
        </span>
        <textarea
          value={words}
          onChange={(e) => setWords(e.target.value)}
          rows={2}
          maxLength={1000}
          disabled={!janus}
          placeholder={t("People who bought tea twice this year but nothing in the last two months")}
          className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13.5px] disabled:opacity-60"
        />
      </label>
      {janus ? (
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <button type="button" onClick={make} disabled={pending || !words.trim()} className="inline-flex h-8 items-center rounded-lg border border-line bg-surface px-3 text-[13px] font-semibold hover:bg-mist disabled:opacity-60">
            {pending ? t("Janus is working on it") : t("Fill in the conditions")}
          </button>
          <span className="text-xs text-muted" aria-live="polite">
            {made ? t("Done. Check the conditions below before you save.") : t("Janus gets your words and the names of your tags, products and filters. No people.")}
          </span>
        </div>
      ) : (
        <p className="mt-2 text-xs text-muted">
          {t.rich("Janus can fill in the conditions for you. Connect it in <a>Settings</a> first.", {
            a: (c) => (
              <Link href="/settings" className="underline">
                {c}
              </Link>
            ),
          })}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-2 text-[13px] text-stamp">
          {error}
        </p>
      )}
    </div>
  );
}

export function SavedFilterEditor({ initial, fields, trigger, janus = false }: { initial?: { id: string; name: string; filter: Filter }; fields: string[]; trigger: "new" | "edit"; /** Janus is connected. */ janus?: boolean }) {
  const mayAsk = useCan("manage");
  const t = useT();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(initial?.name ?? "");
  const [filter, setFilter] = useState<Filter>(initial?.filter ?? emptyFilter());
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  // What was typed last time is not what this filter is now.
  const show = () => {
    setName(initial?.name ?? "");
    setFilter(initial?.filter ?? emptyFilter());
    setError(null);
    setOpen(true);
  };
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
        <Button onClick={show}>
          <Plus size={15} /> {t("New filter")}
        </Button>
      ) : (
        <button onClick={show} className="text-[13px] font-semibold text-blue hover:underline">
          {t("Edit")}
        </button>
      )}
      {open && (
        <div className="fixed inset-0 z-20 grid place-items-center bg-ink/40 p-4" onClick={() => setOpen(false)}>
          <div role="dialog" aria-modal="true" aria-label={t("Saved filter")} onClick={(e) => e.stopPropagation()} className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-2xl bg-surface p-6 shadow-xl">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="font-display text-xl font-semibold">{initial ? t("Edit filter") : t("New filter")}</h2>
              <button aria-label={t("Close")} onClick={() => setOpen(false)} className="grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-mist">
                <X size={17} />
              </button>
            </div>
            {!initial && mayAsk && (
              <FromWords
                janus={janus}
                onFilter={(f, words) => {
                  setFilter(f);
                  setName((n) => n || words.slice(0, 80));
                }}
              />
            )}
            <label className="mb-4 block">
              <span className="mb-1 block text-[13px] font-medium">{t("Name")}</span>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t("VIP customers in Ireland")} className="h-9 w-full rounded-lg border border-line px-3" />
            </label>
            <FilterBuilder value={filter} onChange={setFilter} fields={fields} self={initial?.id} />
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
                      const r = await removeFilter(initial.id);
                      if (r && "error" in r) return setError(r.error);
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
