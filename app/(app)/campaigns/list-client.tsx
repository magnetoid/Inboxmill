"use client";

import { useConfirm } from "@/components/confirm";
import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Copy, Plus, Trash2 } from "lucide-react";
import { useT } from "@/components/i18n";
import { useCan } from "@/components/role";
import { Button } from "@/components/ui";
import { Dialog } from "../forms/forms-client";
import { deleteAction, duplicateAction, newCampaignAction } from "./actions";

/** `sms` and `whatsapp`: whether there is a number to send from. `had`: nothing is connected, but there are text campaigns from before. */
export type TextWays = { connected: boolean; sms: boolean; whatsapp: boolean; had: boolean };

/** Offers only what can go out; the rest is one line that says where to connect it. */
export function SendAs({ text }: { text: TextWays }) {
  const t = useT();
  const ways = [["email", t("Email")], ...(text.sms ? [["sms", "SMS"]] : []), ...(text.whatsapp ? [["whatsapp", "WhatsApp"]] : [])];
  const a = (c: React.ReactNode) => <Link href="/settings#text" className="font-medium text-ink underline">{c}</Link>;
  // Only the owner and admins have the part of Settings for text messages.
  const mine = useCan("manage");
  const missing = !mine
    ? !text.connected || (!text.sms && !text.whatsapp)
      ? t("To send SMS or WhatsApp too, the owner or an admin has to set up text messages.")
      : !text.sms || !text.whatsapp
        ? t("{channel} needs a sender number first. The owner or an admin can add it.", { channel: text.sms ? "WhatsApp" : "SMS" })
        : null
    : !text.connected
    ? text.had
      ? t.rich("Text messages are not connected right now. Connect them again in <a>Settings</a> to send SMS or WhatsApp. The text campaigns you have stay in the list.", { a })
      : t.rich("To send SMS or WhatsApp too, connect a text message service in <a>Settings</a>.", { a })
    : !text.sms && !text.whatsapp
      ? t.rich("To send SMS or WhatsApp too, add a sender number in <a>Settings</a>.", { a })
      : !text.sms || !text.whatsapp
        ? t.rich("{channel} needs a sender number first. Add it in <a>Settings</a>.", { a, channel: text.sms ? "WhatsApp" : "SMS" })
        : null;
  return (
    <fieldset>
      <legend className="mb-1 block text-[13px] font-medium">{t("Send as")}</legend>
      <div className="grid grid-cols-3 gap-2">
        {ways.map(([v, l]) => (
          <label key={v} className="flex cursor-pointer items-center gap-2 rounded-lg border border-line px-3 py-2 text-[13px] font-medium has-[:checked]:border-blue has-[:checked]:bg-blue-soft">
            <input type="radio" name="channel" value={v} defaultChecked={v === "email"} className="accent-blue" />
            {l}
          </label>
        ))}
      </div>
      {ways.length > 1 && <span className="mt-1 block text-xs text-muted">{t("SMS and WhatsApp go through Twilio, to people who agreed to that channel.")}</span>}
      {missing && <span className="mt-1 block text-xs text-muted">{missing}</span>}
    </fieldset>
  );
}

/** On a page, use `NewCampaign` from components/new-campaign: it looks up what is connected. */
export function NewCampaignButton({ text }: { text: TextWays }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <Plus size={15} /> {t("New campaign")}
      </Button>
      {open && (
        <Dialog label={t("New campaign")} title={t("New campaign")} onClose={() => setOpen(false)} width="max-w-md">
          <form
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
            className="space-y-4 text-left"
          >
            <label className="block">
              <span className="mb-1 block text-[13px] font-medium">{t("Name")}</span>
              <input name="name" required autoFocus placeholder={t("Winter tea letter")} className="h-9 w-full rounded-lg border border-line px-3" />
              <span className="mt-1 block text-xs text-muted">{t("Only you see this name.")}</span>
            </label>
            <SendAs text={text} />
            {error && <p role="alert" className="text-[13px] text-stamp">{error}</p>}
            <button disabled={pending} className="inline-flex h-9 items-center rounded-lg bg-blue px-3.5 text-[13px] font-semibold text-white hover:bg-[#1b39c4] disabled:opacity-50">
              {pending ? t("Creating") : t("Create and edit")}
            </button>
          </form>
        </Dialog>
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
