"use client";

import { useConfirm } from "@/components/confirm";
import { useEffect, useState, useTransition } from "react";
import { Trash2 } from "lucide-react";
import { Dialog } from "@/app/(app)/forms/forms-client";
import { field, primary, quiet } from "@/app/(app)/forms/styles";
import type { Block } from "@/lib/email/blocks";
import type { Template } from "@/lib/email/designs";
import { resolveTheme, type ThemePatch } from "@/lib/email/theme";
import { deleteTemplateAction, listTemplatesAction, saveTemplateAction } from "../../actions";
import { blocksSaving, localStarter } from "./blank";
import { Mini } from "./look";
import { useT } from "@/components/i18n";

export function TemplatesDialog({ blocks, styles, brand, onUse, onClose }: { /** The brand's own look: the small pictures wear it. */ brand: ThemePatch; blocks: Block[]; styles: ThemePatch | null; onUse: (t: Template) => void; onClose: () => void }) {
  const t = useT();
  const theme = resolveTheme(brand);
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
  const card = (x: Template, own: boolean) => {
    const name = t(x.name);
    return (
      <li key={x.id} className="relative">
        <button type="button" aria-label={t("Use {name}", { name })} onClick={() => use(x)} className="block w-full overflow-hidden rounded-xl border border-line text-left hover:border-blue">
          <span className="block p-2 pb-0" style={{ background: theme.background }}>
            <span className="mx-auto block w-[168px] overflow-hidden rounded-t-md"><Mini blocks={localStarter(t, x).blocks} theme={resolveTheme(brand, x.styles)} width={168} height={190} /></span>
          </span>
          <span className={`block truncate border-t border-line bg-surface px-3 py-2 text-[13px] font-medium ${own ? "pr-10" : ""}`}>{name}</span>
        </button>
        {own && (
          <button type="button" className="absolute bottom-1 right-1 grid h-7 w-7 place-items-center rounded-lg text-muted hover:bg-mist hover:text-stamp" aria-label={t("Delete {name}", { name })} disabled={pending} onClick={async () => (await ask(t("Delete the template \"{name}\"?", { name }), t("Delete"))) && start(async () => { await deleteTemplateAction(x.id); await load(); })}>
            <Trash2 size={14} />
          </button>
        )}
      </li>
    );
  };
  const grid = "grid grid-cols-1 gap-3 min-[460px]:grid-cols-2 sm:grid-cols-3";
  return (
    <Dialog label={t("Templates")} title={t("Templates")} onClose={onClose} wide>
      {!lists ? (
        <p className="text-[13px] text-muted">{t("Loading")}</p>
      ) : (
        <div className="max-h-[58vh] space-y-4 overflow-y-auto">
          {lists.own.length > 0 && (
            <div>
              <h3 className="mb-2 text-xs font-medium text-muted">{t("Yours")}</h3>
              <ul className={grid}>{lists.own.map((x) => card(x, true))}</ul>
            </div>
          )}
          <div>
            <h3 className="mb-2 text-xs font-medium text-muted">{t("To start from")}</h3>
            <ul className={grid}>{lists.starters.map((x) => card(x, false))}</ul>
          </div>
        </div>
      )}
      <form
        className="border-t border-line pt-4"
        onSubmit={(e) => {
          e.preventDefault();
          const bad = blocks.map(blocksSaving).find(Boolean);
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
