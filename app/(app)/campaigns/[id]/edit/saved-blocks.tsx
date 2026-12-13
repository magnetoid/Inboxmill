"use client";

import { useState, useTransition } from "react";
import { Trash2 } from "lucide-react";
import { useConfirm } from "@/components/confirm";
import { useT } from "@/components/i18n";
import { Dialog } from "@/app/(app)/forms/forms-client";
import { field, primary, quiet } from "@/app/(app)/forms/styles";
import type { Block } from "@/lib/email/blocks";
import { copyBlock, sameBlock } from "@/lib/email/tree";
import { changeSavedBlockAction, deleteSavedBlockAction, renameSavedBlockAction, saveBlockAction } from "../../actions";
import { blockMeta, missing, newId } from "./blank";

export type SavedBlockView = { id: string; name: string; block: Block; emails: number };
/** A copy to put in an email, which knows which saved block it came from. */
export const copyOfSaved = (s: SavedBlockView): Block => ({ ...copyBlock(s.block, newId), saved: s.id }) as Block;

/** The owner's saved blocks: put one in, rename, delete. */
export function SavedBlocksDialog({ list, onList, onUse, onClose }: { list: SavedBlockView[]; onList: (l: SavedBlockView[]) => void; onUse: (b: Block) => void; onClose: () => void }) {
  const t = useT();
  const ask = useConfirm();
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [pending, start] = useTransition();
  const remove = async (s: SavedBlockView) => {
    if (!(await ask(t("Delete the saved block “{name}”? Emails that use it keep their copy.", { name: s.name }), t("Delete")))) return;
    start(async () => onList(await deleteSavedBlockAction(s.id)));
  };
  return (
    <Dialog label={t("Saved blocks")} title={t("Saved blocks")} onClose={onClose}>
      {list.length === 0 ? (
        <p className="text-[13px] text-muted">{t("None yet. Choose a block in the email, then “Save this block” in its settings. Use it for your header, your footer or anything you repeat: one change reaches every draft.")}</p>
      ) : (
        <ul className="max-h-[50vh] divide-y divide-line overflow-y-auto">
          {list.map((s) => (
            <li key={s.id} className="py-2">
              {renaming?.id === s.id ? (
                <form
                  className="flex gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    start(async () => {
                      onList(await renameSavedBlockAction(s.id, renaming.name));
                      setRenaming(null);
                    });
                  }}
                >
                  <input autoFocus required maxLength={200} aria-label={t("Name")} className={field} value={renaming.name} onChange={(e) => setRenaming({ id: s.id, name: e.target.value })} />
                  <button className={primary} disabled={pending}>{t("Save")}</button>
                </form>
              ) : (
                <div className="flex items-center justify-between gap-3">
                  <span className="min-w-0">
                    <span className="block truncate text-[13.5px] font-medium">{s.name}</span>
                    <span className="block text-xs text-muted">
                      {t(blockMeta[s.block.type][0])}, {s.emails ? t("in {n, plural, one {# draft or template} other {# drafts and templates}}", { n: s.emails }) : t("not used in a draft")}
                    </span>
                  </span>
                  <span className="flex shrink-0 gap-1.5">
                    <button type="button" className={quiet} aria-label={t("Use {name}", { name: s.name })} onClick={() => onUse(copyOfSaved(s))}>{t("Use")}</button>
                    <button type="button" className={quiet} aria-label={t("Rename {name}", { name: s.name })} onClick={() => setRenaming({ id: s.id, name: s.name })}>{t("Rename")}</button>
                    <button type="button" className={quiet} aria-label={t("Delete {name}", { name: s.name })} disabled={pending} onClick={() => remove(s)}><Trash2 size={14} /></button>
                  </span>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

/** In a block's settings: keep it for other emails, or what to do with a copy of a saved one. */
export function SavedPart({ b, list, onList, onChange, onPushed }: { b: Block; list: SavedBlockView[]; onList: (l: SavedBlockView[]) => void; onChange: (b: Block) => void; /** Every copy in this email gets it too. */ onPushed: (was: SavedBlockView, now: Block) => void }) {
  const t = useT();
  const ask = useConfirm();
  const [name, setName] = useState<string | null>(null);
  const [said, setSaid] = useState<{ ok: string } | { error: string } | null>(null);
  const [pending, start] = useTransition();
  const from = b.saved ? list.find((s) => s.id === b.saved) : undefined;
  const bad = missing(b);
  const keep = () =>
    start(async () => {
      const r = await saveBlockAction(name ?? "", b);
      if ("error" in r) return setSaid(r);
      onList(r.list);
      onChange({ ...b, saved: r.id });
      setName(null);
      setSaid({ ok: t("Saved. Find it under “Saved blocks”.") });
    });
  const push = async () => {
    if (!from || !(await ask(t("Change “{name}” in every draft and template that uses it? Emails already sent or scheduled stay as they are.", { name: from.name }), t("Save to all drafts"), "plain"))) return;
    start(async () => {
      const r = await changeSavedBlockAction(from.id, b);
      if ("error" in r) return setSaid(r);
      onList(r.list);
      onPushed(from, b);
      setSaid({ ok: r.kept ? t("Changed. {n, plural, one {# email} other {# emails}} with its own version stayed as it was.", { n: r.kept }) : t("Changed in every draft that uses it.") });
    });
  };
  const button = `${quiet} disabled:opacity-50`;
  return (
    <div className="space-y-2 border-t border-line pt-3">
      {from ? (
        <>
          <p className="text-[13px]">{t.rich("Saved block: <b>{name}</b>", { name: from.name, b: (c) => <span className="font-semibold">{c}</span> })}</p>
          {sameBlock(b, from.block) ? (
            <p className="text-xs text-muted">{t("The same as the saved one. Change it here, and you can save the change to all drafts.")}</p>
          ) : (
            <>
              <p className="text-xs text-muted">{t("This copy differs from the saved one.")}</p>
              <div className="flex flex-wrap gap-1.5">
                <button type="button" className={button} disabled={pending || !!bad} onClick={push}>{t("Save to all drafts")}</button>
                <button type="button" className={button} disabled={pending} onClick={() => onChange({ ...copyOfSaved(from), id: b.id } as Block)}>{t("Take the saved one")}</button>
              </div>
            </>
          )}
          <button type="button" className="text-xs text-muted underline hover:text-ink" onClick={() => onChange({ ...b, saved: undefined })}>{t("Make it a block of its own")}</button>
        </>
      ) : name === null ? (
        <button type="button" className={button} disabled={!!bad} title={bad ? t(bad) : undefined} onClick={() => (setSaid(null), setName(""))}>{t("Save this block")}</button>
      ) : (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            keep();
          }}
        >
          <input autoFocus required maxLength={200} aria-label={t("Name of the saved block")} placeholder={t("Name")} className={field} value={name} onChange={(e) => setName(e.target.value)} />
          <button className={primary} disabled={pending}>{t("Save")}</button>
        </form>
      )}
      {said && <p role="status" className={`text-[13px] ${"error" in said ? "text-stamp" : "text-leaf"}`}>{"error" in said ? said.error : said.ok}</p>}
    </div>
  );
}
