"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CopyBox, Dialog, field, primary, quiet } from "../forms/forms-client";
import { quietZoneAction, removeTextAction, saveTextAction, testTextAction } from "./channel-actions";

export type ChannelsView = {
  text: { accountSid: string; smsFrom: string; whatsappFrom: string } | null;
  hookUrl: string;
  push: { browsers: number; known: number };
  workerLine: string;
  timeZone: string;
  zones: string[];
};

const Problem = ({ text }: { text: string | null }) =>
  text ? (
    <p role="alert" className="text-[13px] text-stamp">
      {text}
    </p>
  ) : null;

function TextDialog({ view, onClose }: { view: ChannelsView; onClose: () => void }) {
  const router = useRouter();
  const [accountSid, setSid] = useState(view.text?.accountSid ?? "");
  const [authToken, setToken] = useState("");
  const [smsFrom, setSms] = useState(view.text?.smsFrom ?? "");
  const [whatsappFrom, setWa] = useState(view.text?.whatsappFrom ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <Dialog label="Text messages" title="SMS and WhatsApp through Twilio" onClose={onClose} wide>
      <p className="text-[13px] text-muted">Inboxmill sends text messages through your own Twilio account. Find the Account SID and auth token on the first page of the Twilio console.</p>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const r = await saveTextAction({ accountSid, authToken, smsFrom, whatsappFrom });
            if ("error" in r) return setError(r.error);
            router.refresh();
            onClose();
          });
        }}
      >
        <label className="block text-[13px] font-medium">
          Account SID
          <input className={`${field} num mt-1`} value={accountSid} onChange={(e) => setSid(e.target.value)} placeholder="AC…" autoComplete="off" required />
        </label>
        <label className="block text-[13px] font-medium">
          Auth token
          <input type="password" className={`${field} num mt-1`} value={authToken} onChange={(e) => setToken(e.target.value)} placeholder={view.text ? "Leave empty to keep the saved one" : ""} autoComplete="off" required={!view.text} />
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-[13px] font-medium">
            SMS sender number
            <input className={`${field} num mt-1`} value={smsFrom} onChange={(e) => setSms(e.target.value)} placeholder="+15005550006" inputMode="tel" />
          </label>
          <label className="block text-[13px] font-medium">
            WhatsApp sender number
            <input className={`${field} num mt-1`} value={whatsappFrom} onChange={(e) => setWa(e.target.value)} placeholder="+15005550006" inputMode="tel" />
          </label>
        </div>
        <p className="text-xs text-muted">Leave a sender empty if you do not use that channel. The token is stored encrypted and never shown again.</p>
        <CopyBox label="In Twilio, set this as the address for incoming messages and status callbacks" text={view.hookUrl} />
        <p className="text-xs text-muted">With it, a person who answers STOP is no longer texted, and failed messages are marked.</p>
        <Problem text={error} />
        <div className="flex justify-end gap-2">
          <button type="button" className={quiet} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={primary} disabled={pending}>
            {pending ? "Saving" : "Save"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function TestDialog({ view, onClose }: { view: ChannelsView; onClose: () => void }) {
  const [channel, setChannel] = useState(view.text?.smsFrom ? "sms" : "whatsapp");
  const [to, setTo] = useState("");
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  return (
    <Dialog label="Send a test message" title="Send a test message" onClose={onClose}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const r = await testTextAction({ channel, to });
            setNote("error" in r ? { ok: false, text: r.error } : { ok: true, text: "Twilio accepted the message. It should arrive in a moment." });
          });
        }}
      >
        <label className="block text-[13px] font-medium">
          Channel
          <select className={`${field} mt-1`} value={channel} onChange={(e) => setChannel(e.target.value)}>
            {view.text?.smsFrom && <option value="sms">SMS</option>}
            {view.text?.whatsappFrom && <option value="whatsapp">WhatsApp</option>}
          </select>
        </label>
        <label className="block text-[13px] font-medium">
          Your own number, with country code
          <input className={`${field} num mt-1`} value={to} onChange={(e) => setTo(e.target.value)} placeholder="+353 86 123 4567" inputMode="tel" required />
        </label>
        {note && (
          <p role={note.ok ? "status" : "alert"} className={`text-[13px] ${note.ok ? "text-leaf" : "text-stamp"}`}>
            {note.text}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className={quiet} onClick={onClose}>
            Close
          </button>
          <button type="submit" className={primary} disabled={pending}>
            {pending ? "Sending" : "Send test"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function PushDialog({ view, onClose }: { view: ChannelsView; onClose: () => void }) {
  return (
    <Dialog label="Browser notifications" title="Browser notifications on your site" onClose={onClose} wide>
      <p className="text-[13px] text-muted">A visitor who agrees gets your flow's notifications in their browser, also when your site is closed. It needs the Inboxmill script on your site, and two more things.</p>
      <CopyBox label="1. Save this one line as the file /inboxmill-sw.js at the top level of your shop's site" text={view.workerLine} />
      <CopyBox label={'2. Call this when a visitor presses your own "Notify me" button'} text={`window.inboxmill = window.inboxmill || [];\nwindow.inboxmill.push(["push"]);`} />
      <p className="text-[13px] text-muted">
        The browser then asks the visitor. Browsers only allow that question after a click, and only on an https site. A notification reaches a browser once Inboxmill knows which contact it belongs to: after the visitor signed up through a form or
        clicked a link in one of your emails.
      </p>
      <div className="flex justify-end">
        <button type="button" className={quiet} onClick={onClose}>
          Close
        </button>
      </div>
    </Dialog>
  );
}

function QuietDialog({ view, onClose }: { view: ChannelsView; onClose: () => void }) {
  const router = useRouter();
  const [zone, setZone] = useState(view.timeZone);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <Dialog label="Quiet hours" title="Quiet hours" onClose={onClose}>
      <p className="text-[13px] text-muted">Text messages and notifications are held between 21:00 and 08:00 and go out at 08:00. Email is not held. Choose the time zone your customers live in.</p>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const r = await quietZoneAction(zone);
            if ("error" in r) return setError(r.error);
            router.refresh();
            onClose();
          });
        }}
      >
        <label className="block text-[13px] font-medium">
          Time zone
          <select className={`${field} mt-1`} value={zone} onChange={(e) => setZone(e.target.value)}>
            {view.zones.map((z) => (
              <option key={z} value={z}>
                {z.replace(/_/g, " ")}
              </option>
            ))}
          </select>
        </label>
        <Problem text={error} />
        <div className="flex justify-end gap-2">
          <button type="button" className={quiet} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={primary} disabled={pending}>
            {pending ? "Saving" : "Save"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export function ChannelsPanel({ view }: { view: ChannelsView }) {
  const router = useRouter();
  const [open, setOpen] = useState<"text" | "test" | "push" | "quiet" | null>(null);
  const [pending, start] = useTransition();
  const t = view.text;
  const row = "flex flex-wrap items-center justify-between gap-3 px-5 py-3.5";
  return (
    <>
      <ul className="mt-2 divide-y divide-line">
        <li className={row}>
          <div className="min-w-0">
            <p className="font-medium">SMS and WhatsApp</p>
            <p className="text-xs text-muted">
              {t ? `Twilio account ${t.accountSid.slice(0, 6)}…. ${t.smsFrom ? `SMS from ${t.smsFrom}.` : "No SMS sender."} ${t.whatsappFrom ? `WhatsApp from ${t.whatsappFrom}.` : "No WhatsApp sender."}` : "Sent through your own Twilio account, only to people who agreed to each channel."}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {t && (t.smsFrom || t.whatsappFrom) && (
              <button type="button" className={quiet} onClick={() => setOpen("test")}>
                Send a test
              </button>
            )}
            <button type="button" className={t ? quiet : primary} onClick={() => setOpen("text")}>
              {t ? "Change" : "Connect Twilio"}
            </button>
            {t && (
              <button
                type="button"
                className={quiet}
                disabled={pending}
                onClick={() => {
                  if (!confirm("Disconnect Twilio? Flows skip their SMS and WhatsApp steps until you connect again.")) return;
                  start(async () => {
                    await removeTextAction();
                    router.refresh();
                  });
                }}
              >
                Disconnect
              </button>
            )}
          </div>
        </li>
        <li className={row}>
          <div className="min-w-0">
            <p className="font-medium">Browser notifications</p>
            <p className="text-xs text-muted">
              {view.push.browsers ? `${view.push.browsers.toLocaleString("en-IE")} ${view.push.browsers === 1 ? "browser" : "browsers"} agreed, ${view.push.known.toLocaleString("en-IE")} of them joined to a contact.` : "No browser has agreed yet."}
            </p>
          </div>
          <button type="button" className={quiet} onClick={() => setOpen("push")}>
            Add to your site
          </button>
        </li>
        <li className={row}>
          <div className="min-w-0">
            <p className="font-medium">Quiet hours</p>
            <p className="text-xs text-muted">Text messages and notifications wait between 21:00 and 08:00, {view.timeZone.replace(/_/g, " ")} time.</p>
          </div>
          <button type="button" className={quiet} onClick={() => setOpen("quiet")}>
            Change time zone
          </button>
        </li>
      </ul>
      {open === "text" && <TextDialog view={view} onClose={() => setOpen(null)} />}
      {open === "test" && <TestDialog view={view} onClose={() => setOpen(null)} />}
      {open === "push" && <PushDialog view={view} onClose={() => setOpen(null)} />}
      {open === "quiet" && <QuietDialog view={view} onClose={() => setOpen(null)} />}
    </>
  );
}
