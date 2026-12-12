"use client";

import { useConfirm } from "@/components/confirm";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Copy, Plus, Trash2, X } from "lucide-react";
import { useT } from "@/components/i18n";
import { Button } from "@/components/ui";
import { deleteAction, duplicateAction, newCampaignAction } from "./actions";

export function NewCampaignButton() {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [open]);

  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <Plus size={15} /> {t("New campaign")}
      </Button>
      {open && (
        <div className="fixed inset-0 z-20 grid place-items-center bg-ink/40 p-4" onClick={() => setOpen(false)}>
          <form
            role="dialog"
            aria-modal="true"
            aria-label={t("New campaign")}
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              const name = String(form.get("name") ?? "");
              const channel = String(form.get("channel") ?? "email") as "email" | "sms" | "whatsapp";
              start(async () => {
                const r = await newCampaignAction(name, channel);
                if ("error" in r) setError(r.error);
                else router.push(`/campaigns/${r.id}/edit`);
              });
            }}
            className="w-full max-w-md space-y-4 rounded-2xl bg-surface p-6 text-left shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-xl font-semibold">{t("New campaign")}</h2>
              <button type="button" aria-label={t("Close")} onClick={() => setOpen(false)} className="grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-mist">
                <X size={17} />
              </button>
            </div>
            <label className="block">
              <span className="mb-1 block text-[13px] font-medium">{t("Name")}</span>
              <input name="name" required autoFocus placeholder={t("Winter tea letter")} className="h-9 w-full rounded-lg border border-line px-3" />
              <span className="mt-1 block text-xs text-muted">{t("Only you see this name.")}</span>
            </label>
            <fieldset>
              <legend className="mb-1 block text-[13px] font-medium">{t("Send as")}</legend>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    ["email", t("Email")],
                    ["sms", "SMS"],
                    ["whatsapp", "WhatsApp"],
                  ] as const
                ).map(([v, l]) => (
                  <label key={v} className="flex cursor-pointer items-center gap-2 rounded-lg border border-line px-3 py-2 text-[13px] font-medium has-[:checked]:border-blue has-[:checked]:bg-blue-soft">
                    <input type="radio" name="channel" value={v} defaultChecked={v === "email"} className="accent-blue" />
                    {l}
                  </label>
                ))}
              </div>
              <span className="mt-1 block text-xs text-muted">{t("SMS and WhatsApp go through Twilio, to people who agreed to that channel.")}</span>
            </fieldset>
            {error && <p role="alert" className="text-[13px] text-stamp">{error}</p>}
            <button disabled={pending} className="inline-flex h-9 items-center rounded-lg bg-blue px-3.5 text-[13px] font-semibold text-white hover:bg-[#1b39c4] disabled:opacity-50">
              {pending ? t("Creating") : t("Create and edit")}
            </button>
          </form>
        </div>
      )}
    </>
  );
}

export function RowActions({ id, canDelete }: { id: string; canDelete: boolean }) {
  const t = useT();
  const ask = useConfirm();
  const router = useRouter();
  const [pending, start] = useTransition();
  const btn = "grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-mist hover:text-ink disabled:opacity-40";
  return (
    <span className="inline-flex gap-1">
      <button
        aria-label={t("Duplicate")}
        title={t("Duplicate")}
        disabled={pending}
        className={btn}
        onClick={() =>
          start(async () => {
            const r = await duplicateAction(id);
            if ("id" in r) router.push(`/campaigns/${r.id}/edit`);
          })
        }
      >
        <Copy size={15} />
      </button>
      {canDelete && (
        <button
          aria-label={t("Delete")}
          title={t("Delete")}
          disabled={pending}
          className={btn}
          onClick={async () => {
            if (await ask(t("Delete this draft? This cannot be undone."), t("Delete"))) start(async () => void (await deleteAction(id)));
          }}
        >
          <Trash2 size={15} />
        </button>
      )}
    </span>
  );
}
