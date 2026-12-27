"use client";

import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui";
import { Dialog } from "../forms/forms-client";
import { saveContact, type ActionResult } from "./actions";
import { useT } from "@/components/i18n";

export function AddContactButton() {
  const t = useT();
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const [state, run, pending] = useActionState(saveContact, undefined as ActionResult);
  useEffect(() => {
    if (state && "ok" in state && state.id) {
      setOpen(false);
      router.push(`/audience/${state.id}`);
    }
  }, [state, router]);

  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <Plus size={15} /> {t("Add contact")}
      </Button>
      {open && (
        <Dialog label={t("Add contact")} title={t("Add contact")} onClose={() => setOpen(false)} width="max-w-md">
          <form action={run} className="space-y-3 text-left">
            <label className="block">
              <span className="mb-1 block text-[13px] font-medium">{t("Email")}</span>
              <input name="email" type="email" required autoFocus className="h-9 w-full rounded-lg border border-line px-3" />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block">
                <span className="mb-1 block text-[13px] font-medium">{t("First name")}</span>
                <input name="firstName" className="h-9 w-full rounded-lg border border-line px-3" />
              </label>
              <label className="block">
                <span className="mb-1 block text-[13px] font-medium">{t("Last name")}</span>
                <input name="lastName" className="h-9 w-full rounded-lg border border-line px-3" />
              </label>
            </div>
            <label className="block">
              <span className="mb-1 block text-[13px] font-medium">{t("Tags")}</span>
              <input name="tags" placeholder={t("vip, wholesale")} className="h-9 w-full rounded-lg border border-line px-3" />
              <span className="mt-1 block text-xs text-muted">{t("Separate tags with commas.")}</span>
            </label>
            <p className="text-xs text-muted">{t("Only add people who agreed to receive email from you.")}</p>
            {state && "error" in state && (
              <p role="alert" className="rounded-lg bg-stamp-soft px-3 py-2 text-[13px] text-stamp">
                {state.error}
              </p>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <Button kind="quiet" onClick={() => setOpen(false)}>
                {t("Cancel")}
              </Button>
              <button disabled={pending} className="inline-flex h-9 items-center rounded-lg bg-blue px-3.5 text-[13px] font-semibold text-white hover:bg-[#1b39c4] disabled:opacity-60">
                {t("Add contact")}
              </button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  );
}
