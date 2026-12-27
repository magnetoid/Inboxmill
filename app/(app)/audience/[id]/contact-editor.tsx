"use client";

import { useConfirm } from "@/components/confirm";
import { useActionState, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui";
import { changeStatus, removeContact, saveContact, type ActionResult } from "../actions";
import { useT } from "@/components/i18n";
import { useCan } from "@/components/role";

type C = { id: string; email: string; firstName: string; lastName: string; tags: string[]; status: string; customerOnly: boolean; fields: Record<string, string> };

export function ContactEditor({ contact }: { contact: C }) {
  const t = useT();
  const ask = useConfirm();
  // Only who may send can put someone back on the list. The server checks it again.
  const canSend = useCan("send");
  const [state, run, saving] = useActionState(saveContact, undefined as ActionResult);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const fields = Object.entries(contact.fields);

  return (
    <div className="space-y-6">
      <form action={run} className="space-y-3">
        <input type="hidden" name="id" value={contact.id} />
        <div>
          <p className="text-[13px] font-medium">{t("Email")}</p>
          <p className="text-muted">{contact.email}</p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-[13px] font-medium">{t("First name")}</span>
            <input name="firstName" defaultValue={contact.firstName} className="h-9 w-full rounded-lg border border-line px-3" />
          </label>
          <label className="block">
            <span className="mb-1 block text-[13px] font-medium">{t("Last name")}</span>
            <input name="lastName" defaultValue={contact.lastName} className="h-9 w-full rounded-lg border border-line px-3" />
          </label>
        </div>
        <label className="block">
          <span className="mb-1 block text-[13px] font-medium">{t("Tags")}</span>
          <input name="tags" defaultValue={contact.tags.join(", ")} className="h-9 w-full rounded-lg border border-line px-3" />
        </label>
        {fields.length > 0 && (
          <dl className="grid gap-x-6 gap-y-2 rounded-lg bg-mist/60 p-3 text-[13px] sm:grid-cols-2">
            {fields.map(([k, v]) => (
              <div key={k} className="flex justify-between gap-3">
                <dt className="text-muted">{k}</dt>
                <dd className="truncate font-medium">{v || "–"}</dd>
              </div>
            ))}
          </dl>
        )}
        <div className="flex items-center gap-3">
          <button disabled={saving} className="inline-flex h-9 items-center rounded-lg bg-blue px-3.5 text-[13px] font-semibold text-white hover:bg-[#1b39c4] disabled:opacity-60">
            {t("Save changes")}
          </button>
          {state && "ok" in state && <span className="text-[13px] text-leaf">{t("Saved")}</span>}
          {state && "error" in state && <span className="text-[13px] text-stamp">{state.error}</span>}
        </div>
      </form>

      <div className="border-t border-line pt-5">
        <h2 className="font-display text-base font-semibold">{t("Email status")}</h2>
        {contact.status === "subscribed" ? (
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <p className="text-[13px] text-muted">{t("This contact receives your campaigns.")}</p>
            <Button
              kind="quiet"
              onClick={() =>
                start(async () => {
                  const r = await changeStatus(contact.id, "unsubscribed");
                  setStatusMsg(r && "error" in r ? r.error : null);
                  router.refresh();
                })
              }
            >
              {t("Unsubscribe")}
            </Button>
          </div>
        ) : contact.status === "pending" ? (
          <div className="mt-2 space-y-2">
            <p className="text-[13px] text-muted">{t("This contact signed up on your site and has not pressed the button in the confirmation email yet. They are not emailed until they do.")}</p>
            {canSend && (
              <Button
                kind="quiet"
                onClick={async () => {
                  if (!(await ask(t("Subscribe this contact without their confirmation? Only do this if they asked you to."), t("Subscribe without confirmation"), "plain"))) return;
                  start(async () => {
                    const r = await changeStatus(contact.id, "subscribed");
                    setStatusMsg(r && "error" in r ? r.error : null);
                    router.refresh();
                  });
                }}
              >
                {t("Subscribe without confirmation")}
              </Button>
            )}
          </div>
        ) : contact.status === "complained" ? (
          <p className="mt-2 text-[13px] text-muted">{t("This contact reported your email as spam. They can never be emailed again.")}</p>
        ) : (
          <div className="mt-2 space-y-2">
            <p className="text-[13px] text-muted">
              {contact.status === "bounced"
                ? t("This contact bounced and is not emailed. Only re-subscribe someone who asked you to.")
                : contact.customerOnly
                  ? t("Known only from an order. They get messages about their orders and nothing else, until they sign up.")
                  : t("This contact unsubscribed and is not emailed. Only re-subscribe someone who asked you to.")}
            </p>
            {canSend && (
              <Button
                kind="quiet"
                onClick={async () => {
                  if (!(await ask(t("Re-subscribe this contact? Only do this if they asked you to."), t("Re-subscribe"), "plain"))) return;
                  start(async () => {
                    const r = await changeStatus(contact.id, "subscribed");
                    setStatusMsg(r && "error" in r ? r.error : null);
                    router.refresh();
                  });
                }}
              >
                {t("Re-subscribe")}
              </Button>
            )}
          </div>
        )}
        {statusMsg && <p className="mt-2 text-[13px] text-stamp">{statusMsg}</p>}
      </div>

      <div className="border-t border-line pt-5">
        <h2 className="font-display text-base font-semibold">{t("Delete contact")}</h2>
        <p className="mt-1 text-[13px] text-muted">{t("If this address unsubscribed, bounced or reported spam, it stays blocked even after deleting.")}</p>
        <button
          disabled={pending}
          onClick={async () => {
            if (!(await ask(t("Delete {email}? Their name, address, phone number and messages are deleted. Report numbers and any orders and reviews stay, without their name. A blocked address stays blocked. This cannot be undone.", { email: contact.email }), t("Delete contact")))) return;
            start(async () => {
              await removeContact(contact.id);
              router.push("/audience");
            });
          }}
          className="mt-2 inline-flex h-9 items-center rounded-lg border border-stamp/30 px-3.5 text-[13px] font-semibold text-stamp hover:bg-stamp-soft"
        >
          {t("Delete contact")}
        </button>
      </div>
    </div>
  );
}
