"use client";

import { useConfirm } from "@/components/confirm";
import { useEffect, useState, useTransition } from "react";
import { Trash2 } from "lucide-react";
import { Dialog } from "@/app/(app)/forms/forms-client";
import { field, primary, quiet } from "@/app/(app)/forms/styles";
import type { Block } from "@/lib/email/blocks";
import type { Template } from "@/lib/email/templates";
import type { ThemePatch } from "@/lib/email/theme";
import { deleteTemplateAction, listTemplatesAction, saveTemplateAction } from "../../actions";
import { localStarter, missing } from "./blank";
import { useT } from "@/components/i18n";

export function TemplatesDialog({ blocks, styles, onUse, onClose }: { blocks: Block[]; styles: ThemePatch | null; onUse: (t: Template) => void; onClose: () => void }) {
  const t = useT();
  const ask = useConfirm();
  const [lists, setLists] = useState<{ own: Template[]; starters: Template[] } | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const load = () => listTemplatesAction().then(setLists);
  useEffect(() => {
    load();
  }, []);
  const use = async (x: Template) => {
    if (!blocks.length || (await ask(t("Use this template? It replaces what is in the email now. You can undo it."), t("Use"), "plain"))) onUse(localStarter(t, x));
  };
  const row = (x: Template, own: boolean) => (
    <li key={x.id} className="flex items-center justify-between gap-3 py-2">
      <span className="min-w-0 truncate text-[13.5px] font-medium">{t(x.name)}</span>
      <span className="flex gap-1.5">
        <button className={quiet} aria-label={t("Use {name}", { name: t(x.name) })} onClick={() => use(x)}>
          {t("Use")}
        </button>
        {own && (
          <button className={quiet} aria-label={t("Delete {name}", { name: t(x.name) })} disabled={pending} onClick={async () => (await ask(t("Delete the template \"{name}\"?", { name: t(x.name) }), t("Delete"))) && start(async () => (await deleteTemplateAction(x.id), load()))}>
            <Trash2 size={14} />
          </button>
        )}
      </span>
    </li>
  );
  return (
    <Dialog label={t("Templates")} title={t("Templates")} onClose={onClose}>
      {!lists ? (
        <p className="text-[13px] text-muted">{t("Loading")}</p>
      ) : (
        <div className="max-h-[50vh] overflow-y-auto">
          {lists.own.length > 0 && (
            <>
              <h3 className="text-xs font-medium text-muted">{t("Yours")}</h3>
              <ul className="mb-3 divide-y divide-line">{lists.own.map((x) => row(x, true))}</ul>
            </>
          )}
          <h3 className="text-xs font-medium text-muted">{t("To start from")}</h3>
          <ul className="divide-y divide-line">{lists.starters.map((x) => row(x, false))}</ul>
        </div>
      )}
      <form
        className="border-t border-line pt-4"
        onSubmit={(e) => {
          e.preventDefault();
          const bad = blocks.map(missing).find(Boolean);
          if (bad) return setError(t(bad));
          start(async () => {
            const r = await saveTemplateAction(name, blocks, styles);
            setError("error" in r ? r.error : null);
            if (!("error" in r)) setName("");
            load();
          });
        }}
      >
        <label className="block text-[13px] font-medium">
          {t("Save this email as a template")}
          <span className="mt-1 flex gap-2">
            <input className={field} required maxLength={200} placeholder={t("Name")} value={name} onChange={(e) => setName(e.target.value)} />
            <button className={primary} disabled={pending || !blocks.length}>
              {t("Save")}
            </button>
          </span>
        </label>
        {error && <p role="alert" className="mt-2 text-[13px] text-stamp">{t(error)}</p>}
      </form>
    </Dialog>
  );
}
