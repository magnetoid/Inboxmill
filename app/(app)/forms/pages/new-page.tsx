"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { useT } from "@/components/i18n";
import { Dialog, field, primary, quiet } from "../forms-client";
import { createPageAction } from "./actions";

/** `forms`: the ones that can stand on a page. */
export function NewPageButton({ forms }: { forms: { id: string; name: string }[] }) {
  const t = useT();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <button onClick={() => (setError(null), setOpen(true))} className={quiet}>
        <Plus size={15} /> {t("New page")}
      </button>
      {open && (
        <Dialog label={t("New landing page")} title={t("New landing page")} onClose={() => setOpen(false)}>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              start(async () => {
                const r = await createPageAction(String(data.get("name") ?? ""), String(data.get("form") ?? ""));
                if ("error" in r) setError(r.error);
                else router.push(`/forms/pages/${r.id}`);
              });
            }}
          >
            <label className="block">
              <span className="mb-1 block text-[13px] font-medium">{t("Name")}</span>
              <input name="name" autoFocus maxLength={120} placeholder={t("Spring competition")} className={field} />
              <span className="mt-1 block text-xs text-muted">{t("The page's address is made from it. You can change both later.")}</span>
            </label>
            <label className="block">
              <span className="mb-1 block text-[13px] font-medium">{t("Form on the page")}</span>
              <select name="form" className={field}>
                <option value="">{t("Make a new one")}</option>
                {forms.map((f) => (
                  <option key={f.id} value={f.id}>{f.name}</option>
                ))}
              </select>
            </label>
            {error && <p role="alert" className="text-[13px] text-stamp">{error}</p>}
            <div className="flex gap-2">
              <button disabled={pending} className={primary}>{pending ? t("Creating") : t("Create and edit")}</button>
              <button type="button" onClick={() => setOpen(false)} className={quiet}>{t("Cancel")}</button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  );
}
