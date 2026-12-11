"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CopyBox, Dialog, field, primary, quiet } from "../forms/forms-client";
import { removeJanusAction, saveJanusAction } from "../janus/actions";

export function JanusPanel({ url, hasKey, door }: { url: string; hasKey: boolean; door: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [address, setAddress] = useState(url || "http://127.0.0.1:8643");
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
          <>
            Janus runs at <span className="num text-ink">{url}</span>. Talk to it on the Janus page.
          </>
        ) : (
          "Janus is the assistant that works inside Inboxmill. Connect the Janus you run for this app to use the chat."
        )}
      </p>
      <button type="button" className={hasKey ? quiet : primary} onClick={() => setOpen(true)}>
        {hasKey ? "Change connection" : "Connect Janus"}
      </button>
      {open && (
        <Dialog label="Janus" title="Connect Janus" onClose={close} wide>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              start(async () => {
                const r = await saveJanusAction({ url: address, apiKey });
                if ("error" in r) return setError(r.error);
                router.refresh();
                close();
              });
            }}
          >
            <label className="block text-[13px] font-medium">
              Where Janus runs
              <input className={`${field} num mt-1`} value={address} onChange={(e) => setAddress(e.target.value)} placeholder="http://127.0.0.1:8643" autoComplete="off" required />
            </label>
            <label className="block text-[13px] font-medium">
              Key of Janus&apos;s API
              <input type="password" className={`${field} num mt-1`} value={apiKey} onChange={(e) => setKey(e.target.value)} placeholder={hasKey ? "Leave empty to keep the saved one" : "API_SERVER_KEY in Janus's settings"} autoComplete="off" required={!hasKey} />
            </label>
            <p className="text-xs text-muted">The key is stored encrypted and never shown again. Use a Janus set up for this app only, not your personal one.</p>
            <CopyBox label="Janus reaches Inboxmill through this address. Add it to Janus as an MCP server, with a key from Agent and API access below." text={door} />
            <p className="text-xs text-muted">What you write in the chat, and what Janus reads through its key, goes to the model Janus is set up with.</p>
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
                  onClick={() =>
                    start(async () => {
                      await removeJanusAction();
                      router.refresh();
                      close();
                    })
                  }
                >
                  Disconnect
                </button>
              ) : (
                <span />
              )}
              <div className="flex gap-2">
                <button type="button" className={quiet} onClick={close}>
                  Cancel
                </button>
                <button type="submit" className={primary} disabled={pending}>
                  {pending ? "Saving" : "Save"}
                </button>
              </div>
            </div>
          </form>
        </Dialog>
      )}
    </div>
  );
}
