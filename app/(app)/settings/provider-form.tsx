"use client";

import { startTransition, useActionState, useEffect, useState, useTransition } from "react";
import { Pencil, Plug, X } from "lucide-react";
import type { ProviderKind } from "@/lib/providers/types";
import { saveProviderAction, sendTestEmailAction, type ProviderFormState } from "./actions";

export type SavedProvider = {
  kind: ProviderKind;
  config: Record<string, string | number | boolean>;
  fromName: string;
  fromEmail: string;
  ratePerSecond: number;
  lastNotificationAt: string | null;
} | null;

const field = "h-9 w-full rounded-lg border border-line bg-surface px-3 text-[13px]";

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[13px] font-medium">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-muted">{hint}</span>}
    </label>
  );
}

function Secret({ name, label, saved }: { name: string; label: string; saved: boolean }) {
  const [replace, setReplace] = useState(!saved);
  return (
    <Field label={label}>
      {replace ? (
        <input name={name} type="password" autoComplete="off" className={field} />
      ) : (
        <span className="flex h-9 items-center gap-3 text-[13px]">
          <span className="text-leaf">Saved</span>
          <button type="button" onClick={() => setReplace(true)} className="font-semibold text-blue hover:underline">
            Replace
          </button>
        </span>
      )}
    </Field>
  );
}

function Message({ state }: { state: ProviderFormState }) {
  if (!state) return null;
  return state.error ? (
    <p role="alert" className="text-[13px] text-stamp">{state.error}</p>
  ) : (
    <p role="status" className="text-[13px] text-leaf">{state.ok}</p>
  );
}

const LABEL: Record<ProviderKind, string> = { smtp: "SMTP", ses: "Amazon SES", postmark: "Postmark", resend: "Resend", mailgun: "Mailgun", sendgrid: "SendGrid" };

/** Where each service keeps its webhook settings, in its own words. */
const HOOK_HELP: Record<string, { where: string; events: string }> = {
  postmark: { where: "In Postmark, open your server, then the message stream, then Webhooks, and add a webhook with this address.", events: "Tick Bounce and Spam complaint." },
  resend: { where: "In Resend, open Webhooks and add an endpoint with this address.", events: "Choose the events email.bounced and email.complained." },
  mailgun: { where: "In Mailgun, open Sending, then Webhooks, for your domain.", events: "Put this address under Permanent failure, Temporary failure and Spam complaints." },
  sendgrid: { where: "In SendGrid, open Settings, then Mail Settings, then Event Webhook, and use this address.", events: "Tick Bounced, Dropped and Spam reports." },
};

function ProviderDialog({ saved, webhookUrl, hookUrls, onClose }: { saved: SavedProvider; webhookUrl: string; hookUrls: Record<string, string>; onClose: () => void }) {
  const [kind, setKind] = useState<ProviderKind>(saved?.kind ?? "smtp");
  const [state, action, saving] = useActionState(saveProviderAction, null);
  useEffect(() => {
    if (state?.ok) onClose();
  }, [state, onClose]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  const c = saved?.kind === kind ? saved.config : {};
  const hasSecret = saved?.kind === kind;

  return (
    <div className="fixed inset-0 z-20 grid place-items-center overflow-y-auto bg-ink/40 p-4" onClick={onClose}>
    <form
      // Submitted by hand, not as a form action: React would empty every field after a failed save.
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        startTransition(() => action(data));
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Mail provider"
      onClick={(e) => e.stopPropagation()}
      className="w-full max-w-2xl space-y-5 rounded-2xl bg-surface p-6 shadow-xl"
    >
      <div className="flex items-center justify-between">
        <h2 className="font-display text-xl font-semibold">{saved ? "Edit mail provider" : "Connect a mail provider"}</h2>
        <button type="button" aria-label="Close" onClick={onClose} className="grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-mist">
          <X size={17} />
        </button>
      </div>
      <div role="radiogroup" aria-label="Provider" className="inline-flex flex-wrap rounded-lg bg-mist p-1">
        {(Object.keys(LABEL) as ProviderKind[]).map((k) => (
          <label key={k} className={`cursor-pointer rounded-md px-3 py-1.5 text-[13px] font-semibold ${kind === k ? "bg-surface shadow-sm" : "text-muted"}`}>
            <input type="radio" name="kind" value={k} checked={kind === k} onChange={() => setKind(k)} className="sr-only" />
            {LABEL[k]}
          </label>
        ))}
      </div>

      {kind === "smtp" ? (
        <div key="smtp" className="grid gap-4 sm:grid-cols-2">
          <Field label="SMTP server"><input name="host" defaultValue={String(c.host ?? "")} placeholder="smtp.example.com" className={field} /></Field>
          <div className="grid grid-cols-[1fr_auto] items-end gap-3">
            <Field label="Port"><input name="port" type="number" defaultValue={String(c.port ?? 587)} className={field} /></Field>
            <label className="flex h-9 items-center gap-2 text-[13px]">
              <input type="checkbox" name="secure" defaultChecked={Boolean(c.secure)} className="accent-blue" /> Use TLS from the start (port 465)
            </label>
          </div>
          <Field label="Username"><input name="user" defaultValue={String(c.user ?? "")} autoComplete="off" className={field} /></Field>
          <Secret name="password" label="Password" saved={hasSecret} />
          <p className="text-xs text-muted sm:col-span-2">Bounces that arrive later are not detected with plain SMTP.</p>
        </div>
      ) : kind !== "ses" ? (
        <div key={kind} className="grid gap-4 sm:grid-cols-2">
          {kind === "postmark" && (
            <>
              <Secret name="serverToken" label="Server API token" saved={hasSecret} />
              <Field label="Message stream" hint="A broadcast stream: Postmark keeps newsletters apart from order emails.">
                <input name="messageStream" defaultValue={String(c.messageStream ?? "broadcast")} className={field} />
              </Field>
            </>
          )}
          {kind === "mailgun" && (
            <>
              <Field label="Sending domain"><input name="domain" defaultValue={String(c.domain ?? "")} placeholder="mg.example.com" className={field} /></Field>
              <Field label="Region">
                <select name="region" defaultValue={String(c.region ?? "us")} className={field}>
                  <option value="us">United States</option>
                  <option value="eu">Europe</option>
                </select>
              </Field>
            </>
          )}
          {kind !== "postmark" && <Secret name="apiKey" label="API key" saved={hasSecret} />}
          <div className="rounded-xl bg-mist p-4 text-[13px] sm:col-span-2">
            <p className="font-semibold">Get bounces and complaints back from {LABEL[kind]}</p>
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-muted">
              <li>{HOOK_HELP[kind].where}</li>
              <li>
                Address: <code className="break-all rounded bg-surface px-1.5 py-0.5 text-ink">{hookUrls[kind]}</code>
              </li>
              <li>{HOOK_HELP[kind].events}</li>
            </ol>
            <p className="mt-2 text-xs text-muted">Keep this address to yourself: it lets the service report to Inboxmill.</p>
            <p className="mt-3 text-muted">
              Last notification received:{" "}
              <span className="font-medium text-ink">{saved?.kind === kind && saved.lastNotificationAt ? new Date(saved.lastNotificationAt).toLocaleString("en-IE") : "never"}</span>
            </p>
          </div>
        </div>
      ) : (
        <div key="ses" className="grid gap-4 sm:grid-cols-2">
          <Field label="Region"><input name="region" defaultValue={String(c.region ?? "")} placeholder="eu-west-1" className={field} /></Field>
          <Field label="Configuration set" hint="Optional. Needed for bounce and complaint events.">
            <input name="configurationSet" defaultValue={String(c.configurationSet ?? "")} className={field} />
          </Field>
          <Field label="Access key ID"><input name="accessKeyId" defaultValue={String(c.accessKeyId ?? "")} autoComplete="off" className={field} /></Field>
          <Secret name="secretAccessKey" label="Secret access key" saved={hasSecret} />
          <div className="rounded-xl bg-mist p-4 text-[13px] sm:col-span-2">
            <p className="font-semibold">Get bounces and complaints back from SES</p>
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-muted">
              <li>In Amazon SNS, create a topic.</li>
              <li>
                Subscribe this address to the topic over HTTPS: <code className="break-all rounded bg-surface px-1.5 py-0.5 text-ink">{webhookUrl}</code>
              </li>
              <li>In SES, point your configuration set&apos;s bounce and complaint events at the topic.</li>
            </ol>
            <p className="mt-3 text-muted">
              Last notification received:{" "}
              <span className="font-medium text-ink">{saved?.kind === "ses" && saved.lastNotificationAt ? new Date(saved.lastNotificationAt).toLocaleString("en-IE") : "never"}</span>
            </p>
          </div>
        </div>
      )}

      <div className="grid gap-4 border-t border-line pt-5 sm:grid-cols-3">
        <Field label="From name"><input name="fromName" defaultValue={saved?.fromName ?? ""} className={field} /></Field>
        <Field label="From address"><input name="fromEmail" type="email" defaultValue={saved?.fromEmail ?? ""} className={field} /></Field>
        <Field label="Emails per second" hint="The most that goes out each second. Check your provider's limit.">
          <input name="ratePerSecond" type="number" min={1} max={1000} defaultValue={saved?.ratePerSecond ?? 10} className={field} />
        </Field>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button disabled={saving} className="inline-flex h-9 items-center rounded-lg bg-blue px-3.5 text-[13px] font-semibold text-white hover:bg-[#1b39c4] disabled:opacity-50">
          {saving ? "Saving" : "Save"}
        </button>
        <button type="button" onClick={onClose} className="inline-flex h-9 items-center rounded-lg border border-line px-3.5 text-[13px] font-semibold hover:bg-mist">
          Cancel
        </button>
        <Message state={state} />
      </div>
    </form>
    </div>
  );
}

/** Summary of the connected provider; the settings themselves open in a dialog. */
export function ProviderPanel({ saved, webhookUrl, hookUrls }: { saved: SavedProvider; webhookUrl: string; hookUrls: Record<string, string> }) {
  const [open, setOpen] = useState(false);
  const [test, setTest] = useState<ProviderFormState>(null);
  const [testing, startTest] = useTransition();
  const c = saved?.config ?? {};

  return (
    <div className="px-5 pb-5 pt-2">
      {saved ? (
        <dl className="grid gap-x-8 gap-y-3 text-[13px] sm:grid-cols-4">
          <div>
            <dt className="text-xs text-muted">Provider</dt>
            <dd className="font-medium">{saved.kind === "smtp" ? `SMTP, ${c.host}` : saved.kind === "ses" ? `Amazon SES, ${c.region}` : saved.kind === "mailgun" ? `Mailgun, ${c.domain}` : LABEL[saved.kind]}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted">Sends as</dt>
            <dd className="truncate font-medium">{saved.fromName} &lt;{saved.fromEmail}&gt;</dd>
          </div>
          <div>
            <dt className="text-xs text-muted">Speed</dt>
            <dd className="font-medium">{saved.ratePerSecond} emails per second</dd>
          </div>
          <div>
            <dt className="text-xs text-muted">Bounces and complaints</dt>
            <dd className="font-medium">
              {saved.kind === "smtp"
                ? "Not detected with plain SMTP"
                : saved.lastNotificationAt
                  ? `Last notice ${new Date(saved.lastNotificationAt).toLocaleString("en-IE")}`
                  : "No notice received yet"}
            </dd>
          </div>
        </dl>
      ) : (
        <p className="text-[13px] text-muted">Connect SMTP, Amazon SES, Postmark, Resend, Mailgun or SendGrid to send campaigns. Nothing is sent until you do.</p>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button
          onClick={() => setOpen(true)}
          className={`inline-flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-[13px] font-semibold ${saved ? "border border-line hover:bg-mist" : "bg-blue text-white hover:bg-[#1b39c4]"}`}
        >
          {saved ? <><Pencil size={14} /> Edit</> : <><Plug size={15} /> Connect a provider</>}
        </button>
        {saved && (
          <button
            disabled={testing}
            onClick={() => startTest(async () => setTest(await sendTestEmailAction()))}
            className="inline-flex h-9 items-center rounded-lg border border-line px-3.5 text-[13px] font-semibold hover:bg-mist disabled:opacity-50"
          >
            {testing ? "Sending" : "Send a test email to me"}
          </button>
        )}
        <Message state={test} />
      </div>
      {open && <ProviderDialog saved={saved} webhookUrl={webhookUrl} hookUrls={hookUrls} onClose={() => setOpen(false)} />}
    </div>
  );
}
