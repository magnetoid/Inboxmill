"use client";

import { useEffect, useState, useTransition } from "react";
import { Trash2 } from "lucide-react";
import { Dialog } from "@/app/(app)/forms/forms-client";
import { field, primary, quiet } from "@/app/(app)/forms/styles";
import type { Block } from "@/lib/email/blocks";
import type { Template } from "@/lib/email/templates";
import type { ThemePatch } from "@/lib/email/theme";
import { deleteTemplateAction, listTemplatesAction, saveTemplateAction } from "../../actions";
import { missing } from "./blank";

export function TemplatesDialog({ blocks, styles, onUse, onClose }: { blocks: Block[]; styles: ThemePatch | null; onUse: (t: Template) => void; onClose: () => void }) {
  const [lists, setLists] = useState<{ own: Template[]; starters: Template[] } | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const load = () => listTemplatesAction().then(setLists);
  useEffect(() => {
    load();
  }, []);
  const use = (t: Template) => {
    if (!blocks.length || confirm("This replaces what is in the email now. You can undo it.")) onUse(t);
  };
  const row = (t: Template, own: boolean) => (
    <li key={t.id} className="flex items-center justify-between gap-3 py-2">
      <span className="min-w-0 truncate text-[13.5px] font-medium">{t.name}</span>
      <span className="flex gap-1.5">
        <button className={quiet} aria-label={`Use ${t.name}`} onClick={() => use(t)}>
          Use
        </button>
        {own && (
          <button className={quiet} aria-label={`Delete ${t.name}`} disabled={pending} onClick={() => confirm(`Delete the template "${t.name}"?`) && start(async () => (await deleteTemplateAction(t.id), load()))}>
            <Trash2 size={14} />
          </button>
        )}
      </span>
    </li>
  );
  return (
    <Dialog label="Templates" title="Templates" onClose={onClose}>
      {!lists ? (
        <p className="text-[13px] text-muted">Loading</p>
      ) : (
        <div className="max-h-[50vh] overflow-y-auto">
          {lists.own.length > 0 && (
            <>
              <h3 className="text-xs font-medium text-muted">Yours</h3>
              <ul className="mb-3 divide-y divide-line">{lists.own.map((t) => row(t, true))}</ul>
            </>
          )}
          <h3 className="text-xs font-medium text-muted">To start from</h3>
          <ul className="divide-y divide-line">{lists.starters.map((t) => row(t, false))}</ul>
        </div>
      )}
      <form
        className="border-t border-line pt-4"
        onSubmit={(e) => {
          e.preventDefault();
          const bad = blocks.map(missing).find(Boolean);
          if (bad) return setError(bad);
          start(async () => {
            const r = await saveTemplateAction(name, blocks, styles);
            setError("error" in r ? r.error : null);
            if (!("error" in r)) setName("");
            load();
          });
        }}
      >
        <label className="block text-[13px] font-medium">
          Save this email as a template
          <span className="mt-1 flex gap-2">
            <input className={field} required maxLength={200} placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} />
            <button className={primary} disabled={pending || !blocks.length}>
              Save
            </button>
          </span>
        </label>
        {error && <p role="alert" className="mt-2 text-[13px] text-stamp">{error}</p>}
      </form>
    </Dialog>
  );
}
