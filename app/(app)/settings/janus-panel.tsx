"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CopyBox, Dialog, field, primary, quiet } from "../forms/forms-client";
import { removeJanusAction, saveJanusAction } from "../janus/actions";
import { useConfirm } from "@/components/confirm";
import { useT } from "@/components/i18n";

/** Where Janus listens when it runs beside Inboxmill. */
const LOCAL = "http://127.0.0.1:8643";

export function JanusPanel({ url, hasKey, door }: { url: string; hasKey: boolean; door: string }) {
  const t = useT();
  const ask = useConfirm();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [address, setAddress] = useState(url || LOCAL);
  const [apiKey, setKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const close = () => {
    setOpen(false);
    setError(null);
    setKey("");
  };
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
      <p className="max-w-[60ch] text-[13.5px] text-muted">
        {hasKey ? (
          t.rich("Janus runs at <code>{url}</code>. Talk to it on the Janus page.", { url, code: (c) => <span className="num text-ink">{c}</span> })
        ) : (
          t("Janus is the assistant that works inside Inboxmill. Connect the Janus you run for this app to use the chat.")
        )}
      </p>
      <button type="button" className={hasKey ? quiet : primary} onClick={() => setOpen(true)}>
        {hasKey ? t("Change connection") : t("Connect Janus")}
      </button>
      {open && (
        <Dialog label="Janus" title={t("Connect Janus")} onClose={close} wide>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              start(async () => {
                const r = await saveJanusAction({ url: address, apiKey });
                if ("error" in r) return setError(t(r.error));
                router.refresh();
                close();
              });
            }}
          >
            <label className="block text-[13px] font-medium">
              {t("Where Janus runs")}
              <input className={`${field} num mt-1`} value={address} onChange={(e) => setAddress(e.target.value)} placeholder={LOCAL} autoComplete="off" required />
            </label>
            <label className="block text-[13px] font-medium">
              {t("Key of Janus's API")}
              <input type="password" className={`${field} num mt-1`} value={apiKey} onChange={(e) => setKey(e.target.value)} placeholder={hasKey ? t("Leave empty to keep the saved one") : t("API_SERVER_KEY in Janus's settings")} autoComplete="off" required={!hasKey} />
            </label>
            <p className="text-xs text-muted">{t("The key is stored encrypted and never shown again. Use a Janus set up for this app only, not your personal one.")}</p>
            <CopyBox label={t("Janus reaches Inboxmill through this address. Add it to Janus as an MCP server, with a key from Agent and API access below.")} text={door} />
            <p className="text-xs text-muted">{t("What you write in the chat, and what Janus reads through its key, goes to the model Janus is set up with.")}</p>
            {error && (
              <p role="alert" className="text-[13px] text-stamp">
                {error}
              </p>
            )}
            <div className="flex flex-wrap justify-between gap-2">
              {hasKey ? (
                <button
                  type="button"
                  className={quiet}
                  disabled={pending}
                  onClick={async () => {
                    if (!(await ask(t("Disconnect {service}? The saved key is deleted.", { service: "Janus" }), t("Disconnect")))) return;
                    start(async () => {
                      await removeJanusAction();
                      router.refresh();
                      close();
                    });
                  }}
                >
                  {t("Disconnect")}
                </button>
              ) : (
                <span />
              )}
              <div className="flex gap-2">
                <button type="button" className={quiet} onClick={close}>
                  {t("Cancel")}
                </button>
                <button type="submit" className={primary} disabled={pending}>
                  {pending ? t("Saving") : t("Save")}
                </button>
              </div>
            </div>
          </form>
        </Dialog>
      )}
    </div>
  );
}
