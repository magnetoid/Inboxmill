"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Dialog, field, primary, quiet } from "../../forms/forms-client";
import { saveChannels } from "../actions";
import { useFormat, useT } from "@/components/i18n";
import { boxesFor } from "./number-boxes";

type View = { id: string; phone: string | null; sms: string | null; whatsapp: string | null; browsers: number };

/** The person's phone number and what they agreed to besides email. */
export function ContactChannels({ contact }: { contact: View }) {
  const t = useT();
  const f = useFormat();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [phone, setPhone] = useState(contact.phone ?? "");
  const [sms, setSms] = useState(!!contact.sms);
  const [whatsapp, setWhatsapp] = useState(!!contact.whatsapp);
  /** What the boxes said before anyone touched them. */
  const [seen, setSeen] = useState({ sms: !!contact.sms, whatsapp: !!contact.whatsapp });
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const line = (label: string, at: string | null) => (
    <div className="flex justify-between gap-4 py-1.5">
      <dt className="text-muted">{label}</dt>
      <dd className="font-medium">{at ? t("Agreed {day}", { day: f.date(at) }) : t("Not agreed")}</dd>
    </div>
  );
  // What is known now: a STOP may have come in since this page was first shown.
  const show = () => {
    const now = { sms: !!contact.sms, whatsapp: !!contact.whatsapp };
    setPhone(contact.phone ?? "");
    setSms(now.sms);
    setWhatsapp(now.whatsapp);
    setSeen(now);
    setError(null);
    setOpen(true);
  };
  const typed = (number: string) => {
    const boxes = boxesFor(contact, phone, number);
    setPhone(number);
    if (!boxes) return;
    setSms(boxes.sms);
    setWhatsapp(boxes.whatsapp);
    setSeen(boxes);
  };
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3 px-5 pb-4 pt-2">
        <dl className="min-w-[260px] flex-1 text-[13px]">
          <div className="flex justify-between gap-4 py-1.5">
            <dt className="text-muted">{t("Phone")}</dt>
            <dd className="num font-medium">{contact.phone ?? t("None")}</dd>
          </div>
          {line("SMS", contact.sms)}
          {line("WhatsApp", contact.whatsapp)}
          <div className="flex justify-between gap-4 py-1.5">
            <dt className="text-muted">{t("Browser notifications")}</dt>
            <dd className="font-medium">{contact.browsers ? t("{n, plural, one {1 browser agreed} other {{count} browsers agreed}}", { n: contact.browsers, count: String(contact.browsers) }) : t("No browser agreed")}</dd>
          </div>
        </dl>
        <button type="button" className={quiet} onClick={show}>
          {t("Change")}
        </button>
      </div>
      {open && (
        <Dialog label={t("Phone and consent")} title={t("Phone and consent")} onClose={() => setOpen(false)}>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              start(async () => {
                const r = await saveChannels({ id: contact.id, phone, sms, whatsapp, seen });
                if (r && "untick" in r) {
                  if (r.untick.includes("sms")) setSms(false);
                  if (r.untick.includes("whatsapp")) setWhatsapp(false);
                  setSeen((was) => ({ sms: was.sms && !r.untick.includes("sms"), whatsapp: was.whatsapp && !r.untick.includes("whatsapp") }));
                }
                if (r && "error" in r) return setError(t(r.error));
                router.refresh();
                setOpen(false);
              });
            }}
          >
            <label className="block text-[13px] font-medium">
              {t("Phone number, with country code")}
              <input className={`${field} num mt-1`} value={phone} onChange={(e) => typed(e.target.value)} placeholder="+353 86 123 4567" inputMode="tel" />
            </label>
            <label className="flex items-start gap-2 text-[13px]">
              <input type="checkbox" className="mt-0.5" checked={sms} onChange={(e) => setSms(e.target.checked)} />
              <span>{t("This person agreed to get SMS from you on this number.")}</span>
            </label>
            <label className="flex items-start gap-2 text-[13px]">
              <input type="checkbox" className="mt-0.5" checked={whatsapp} onChange={(e) => setWhatsapp(e.target.checked)} />
              <span>{t("This person agreed to get WhatsApp messages from you on this number.")}</span>
            </label>
            <p className="text-xs text-muted">{t("Tick a box only if they really agreed: agreeing to email is not agreeing to texts. If you change the number, tick the boxes again only if they agreed for the new one. Someone who replies STOP is unticked by Inboxmill.")}</p>
            {error && (
              <p role="alert" className="text-[13px] text-stamp">
                {error}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" className={quiet} onClick={() => setOpen(false)}>
                {t("Cancel")}
              </button>
              <button type="submit" className={primary} disabled={pending}>
                {pending ? t("Saving") : t("Save")}
              </button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  );
}
