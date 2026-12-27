"use client";

import { startTransition, useActionState, useEffect, useState, useTransition } from "react";
import { Pencil, Plug } from "lucide-react";
import type { ProviderKind } from "@/lib/providers/types";
import { useFormat, useT } from "@/components/i18n";
import { m } from "@/lib/i18n/translate";
import { Dialog } from "../forms/forms-client";
import { checkHelp } from "./provider-help";
import { saveProviderAction, sendTestEmailAction, type ProviderFormState } from "./actions";

export type SavedProvider = {
  kind: ProviderKind;
  config: Record<string, string | number | boolean>;
  fromName: string;
  fromEmail: string;
  ratePerSecond: number;
  lastNotificationAt: string | null;
  /** Why the last check of the details failed. */
  lastError: string | null;
} | null;

const field = "h-9 w-full rounded-lg border border-line bg-surface px-3 text-[13px]";
/** What toLocaleString() shows with no options: the date and the time with seconds. */
const LONG: Intl.DateTimeFormatOptions = { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" };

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
  const t = useT();
  const [replace, setReplace] = useState(!saved);
  return (
    <Field label={label}>
      {replace ? (
        <input name={name} type="password" autoComplete="off" className={field} />
      ) : (
        <span className="flex h-9 items-center gap-3 text-[13px]">
          <span className="text-leaf">{t("Saved")}</span>
          <button type="button" onClick={() => setReplace(true)} className="font-semibold text-blue hover:underline">
            {t("Replace")}
          </button>
        </span>
      )}
    </Field>
  );
}

function Message({ state }: { state: ProviderFormState }) {
  const t = useT();
  if (!state) return null;
  if (state.warning) return <p role="alert" className="min-w-0 break-words text-[13px] text-stamp">{t(state.warning)}</p>;
  return state.error ? (
    <p role="alert" className="min-w-0 max-w-[70ch] break-words text-[13px] text-stamp">{t(state.error)}</p>
  ) : (
    <p role="status" className="text-[13px] text-leaf">{state.ok && t(state.ok)}</p>
  );
}

/** Example values, shown as they are in every language. */
const EXAMPLE = { smtp: "smtp.example.com", mailgun: "mg.example.com", region: "eu-west-1" };

const LABEL: Record<ProviderKind, string> = { smtp: "SMTP", ses: "Amazon SES", postmark: "Postmark", resend: "Resend", mailgun: "Mailgun", sendgrid: "SendGrid" };

/** Where each service keeps its webhook settings, in its own words. */
const HOOK_HELP: Record<string, { where: string; events: string }> = {
  postmark: { where: m("In Postmark, open your server, then the message stream, then Webhooks, and add a webhook with this address."), events: m("Tick Bounce and Spam complaint.") },
  resend: { where: m("In Resend, open Webhooks and add an endpoint with this address."), events: m("Choose the events email.bounced and email.complained.") },
  mailgun: { where: m("In Mailgun, open Sending, then Webhooks, for your domain."), events: m("Put this address under Permanent failure, Temporary failure and Spam complaints.") },
  sendgrid: { where: m("In SendGrid, open Settings, then Mail Settings, then Event Webhook, and use this address."), events: m("Tick Bounced, Dropped and Spam reports.") },
};

function ProviderDialog({ saved, webhookUrl, hookUrls, onClose }: { saved: SavedProvider; webhookUrl: string; hookUrls: Record<string, string>; onClose: () => void }) {
  const t = useT();
  const f = useFormat();
  const [kind, setKind] = useState<ProviderKind>(saved?.kind ?? "smtp");
  const [state, action, saving] = useActionState(saveProviderAction, null);
  useEffect(() => {
    if (state?.ok && !state.warning) onClose();
  }, [state, onClose]);
  // The last save that worked, also after one that was refused: what was typed since then is not saved.
  const [kept, setKept] = useState<ProviderFormState>(null);
  if (state?.ok && state !== kept) setKept(state);
  const c = saved?.kind === kind ? saved.config : {};
  const hasSecret = saved?.kind === kind;

  return (
    <Dialog wide label={t("Mail provider")} title={saved ? t("Edit mail provider") : t("Connect a mail provider")} onClose={onClose} saved={kept}>
    <form
      // Submitted by hand, not as a form action: React would empty every field after a failed save.
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        startTransition(() => action(data));
      }}
      className="space-y-5"
    >
      <div role="radiogroup" aria-label={t("Provider")} className="inline-flex flex-wrap rounded-lg bg-mist p-1">
        {(Object.keys(LABEL) as ProviderKind[]).map((k) => (
          <label key={k} className={`cursor-pointer rounded-md px-3 py-1.5 text-[13px] font-semibold ${kind === k ? "bg-surface shadow-sm" : "text-muted"}`}>
            <input type="radio" name="kind" value={k} checked={kind === k} onChange={() => setKind(k)} className="sr-only" />
            {LABEL[k]}
          </label>
        ))}
      </div>

      {kind === "smtp" ? (
        <div key="smtp" className="grid gap-4 sm:grid-cols-2">
          <Field label={t("SMTP server")}><input name="host" defaultValue={String(c.host ?? "")} placeholder={EXAMPLE.smtp} className={field} /></Field>
          <div className="grid grid-cols-[1fr_auto] items-end gap-3">
            <Field label={t("Port")}><input name="port" type="number" defaultValue={String(c.port ?? 587)} className={field} /></Field>
            <label className="flex h-9 items-center gap-2 text-[13px]">
              <input type="checkbox" name="secure" defaultChecked={Boolean(c.secure)} className="accent-blue" /> {t("Use TLS from the start (port 465)")}
            </label>
          </div>
          <Field label={t("Username")}><input name="user" defaultValue={String(c.user ?? "")} autoComplete="off" className={field} /></Field>
          <Secret name="password" label={t("Password")} saved={hasSecret} />
          <p className="text-xs text-muted sm:col-span-2">{t("Bounces that arrive later are not detected with plain SMTP.")}</p>
        </div>
      ) : kind !== "ses" ? (
        <div key={kind} className="grid gap-4 sm:grid-cols-2">
          {kind === "postmark" && (
            <>
              <Secret name="serverToken" label={t("Server API token")} saved={hasSecret} />
              <Field label={t("Message stream")} hint={t("A broadcast stream: Postmark keeps newsletters apart from order emails.")}>
                <input name="messageStream" defaultValue={String(c.messageStream ?? "broadcast")} className={field} />
              </Field>
            </>
          )}
          {kind === "mailgun" && (
            <>
              <Field label={t("Sending domain")}><input name="domain" defaultValue={String(c.domain ?? "")} placeholder={EXAMPLE.mailgun} className={field} /></Field>
              <Field label={t("Region")}>
                <select name="region" defaultValue={String(c.region ?? "us")} className={field}>
                  <option value="us">{t("United States")}</option>
                  <option value="eu">{t("Europe")}</option>
                </select>
              </Field>
            </>
          )}
          {kind !== "postmark" && <Secret name="apiKey" label={t("API key")} saved={hasSecret} />}
          <div className="rounded-xl bg-mist p-4 text-[13px] sm:col-span-2">
            <p className="font-semibold">{t("Get bounces and complaints back from {service}", { service: LABEL[kind] })}</p>
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-muted">
              <li>{t(HOOK_HELP[kind].where)}</li>
              <li>
                {t.rich("Address: <code>{url}</code>", { url: hookUrls[kind], code: (ch) => <code className="break-all rounded bg-surface px-1.5 py-0.5 text-ink">{ch}</code> })}
              </li>
              <li>{t(HOOK_HELP[kind].events)}</li>
            </ol>
            <p className="mt-2 text-xs text-muted">{t("Keep this address to yourself: it lets the service report to Inboxmill.")}</p>
            <p className="mt-3 text-muted">
              {t.rich("Last notification received: <b>{when}</b>", {
                when: saved?.kind === kind && saved.lastNotificationAt ? f.dateWith(saved.lastNotificationAt, LONG) : t("never"),
                b: (ch) => <span className="font-medium text-ink">{ch}</span>,
              })}
            </p>
          </div>
        </div>
      ) : (
        <div key="ses" className="grid gap-4 sm:grid-cols-2">
          <Field label={t("Region")}><input name="region" defaultValue={String(c.region ?? "")} placeholder={EXAMPLE.region} className={field} /></Field>
          <Field label={t("Configuration set")} hint={t("Optional. Needed for bounce and complaint events.")}>
            <input name="configurationSet" defaultValue={String(c.configurationSet ?? "")} className={field} />
          </Field>
          <Field label={t("Access key ID")}><input name="accessKeyId" defaultValue={String(c.accessKeyId ?? "")} autoComplete="off" className={field} /></Field>
          <Secret name="secretAccessKey" label={t("Secret access key")} saved={hasSecret} />
          <div className="rounded-xl bg-mist p-4 text-[13px] sm:col-span-2">
            <p className="font-semibold">{t("Get bounces and complaints back from {service}", { service: "SES" })}</p>
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-muted">
              <li>{t("In Amazon SNS, create a topic.")}</li>
              <li>
                {t.rich("Subscribe this address to the topic over HTTPS: <code>{url}</code>", { url: webhookUrl, code: (ch) => <code className="break-all rounded bg-surface px-1.5 py-0.5 text-ink">{ch}</code> })}
              </li>
              <li>{t("In SES, point your configuration set's bounce and complaint events at the topic.")}</li>
            </ol>
            <p className="mt-3 text-muted">
              {t.rich("Last notification received: <b>{when}</b>", {
                when: saved?.kind === "ses" && saved.lastNotificationAt ? f.dateWith(saved.lastNotificationAt, LONG) : t("never"),
                b: (ch) => <span className="font-medium text-ink">{ch}</span>,
              })}
            </p>
          </div>
        </div>
      )}

      <div className="grid gap-4 border-t border-line pt-5 sm:grid-cols-3">
        <Field label={t("From name")}><input name="fromName" defaultValue={saved?.fromName ?? ""} className={field} /></Field>
        <Field label={t("From address")}><input name="fromEmail" type="email" defaultValue={saved?.fromEmail ?? ""} className={field} /></Field>
        <Field label={t("Emails per second")} hint={t("The most that goes out each second. Check your provider's limit.")}>
          <input name="ratePerSecond" type="number" min={1} max={1000} defaultValue={saved?.ratePerSecond ?? 10} className={field} />
        </Field>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button disabled={saving} className="inline-flex h-9 items-center rounded-lg bg-blue px-3.5 text-[13px] font-semibold text-white hover:bg-[#1b39c4] disabled:opacity-50">
          {saving ? t("Saving") : t("Save")}
        </button>
        <button type="button" onClick={onClose} className="inline-flex h-9 items-center rounded-lg border border-line px-3.5 text-[13px] font-semibold hover:bg-mist">
          {state?.warning ? t("Close") : t("Cancel")}
        </button>
        <Message state={state} />
      </div>
    </form>
    </Dialog>
  );
}

/** Summary of the connected provider; the settings themselves open in a dialog. */
export function ProviderPanel({ saved, webhookUrl, hookUrls }: { saved: SavedProvider; webhookUrl: string; hookUrls: Record<string, string> }) {
  const t = useT();
  const f = useFormat();
  const [open, setOpen] = useState(false);
  const [test, setTest] = useState<ProviderFormState>(null);
  const [testing, startTest] = useTransition();
  const c = saved?.config ?? {};

  return (
    <div className="px-5 pb-5 pt-2">
      {saved ? (
        <dl className="grid gap-x-8 gap-y-3 text-[13px] sm:grid-cols-4">
          <div>
            <dt className="text-xs text-muted">{t("Provider")}</dt>
            <dd className="font-medium">{saved.kind === "smtp" ? `SMTP, ${c.host}` : saved.kind === "ses" ? `Amazon SES, ${c.region}` : saved.kind === "mailgun" ? `Mailgun, ${c.domain}` : LABEL[saved.kind]}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted">{t("Sends as")}</dt>
            <dd className="truncate font-medium">{`${saved.fromName} <${saved.fromEmail}>`}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted">{t("Speed")}</dt>
            <dd className="font-medium">{t("{n, plural, one {# email per second} other {# emails per second}}", { n: saved.ratePerSecond })}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted">{t("Bounces and complaints")}</dt>
            <dd className="font-medium">
              {saved.kind === "smtp"
                ? t("Not detected with plain SMTP")
                : saved.lastNotificationAt
                  ? t("Last notice {when}", { when: f.dateWith(saved.lastNotificationAt, LONG) })
                  : t("No notice received yet")}
            </dd>
          </div>
        </dl>
      ) : (
        <p className="text-[13px] text-muted">{t("Connect SMTP, Amazon SES, Postmark, Resend, Mailgun or SendGrid to send campaigns. Nothing is sent until you do.")}</p>
      )}
      {saved?.lastError && (
        <p className="mt-3 max-w-[70ch] break-words text-[13px] text-stamp">
          {t("The last check of these details failed.")} {checkHelp(t, saved.kind, saved.lastError)} {t("Send yourself a test email to see if sending works.")}
        </p>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button
          onClick={() => setOpen(true)}
          className={`inline-flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-[13px] font-semibold ${saved ? "border border-line hover:bg-mist" : "bg-blue text-white hover:bg-[#1b39c4]"}`}
        >
          {saved ? <><Pencil size={14} /> {t("Edit")}</> : <><Plug size={15} /> {t("Connect a provider")}</>}
        </button>
        {saved && (
          <button
            disabled={testing}
            onClick={() => startTest(async () => setTest(await sendTestEmailAction()))}
            className="inline-flex h-9 items-center rounded-lg border border-line px-3.5 text-[13px] font-semibold hover:bg-mist disabled:opacity-50"
          >
            {testing ? t("Sending") : t("Send a test email to me")}
          </button>
        )}
        <Message state={test} />
      </div>
      {open && <ProviderDialog saved={saved} webhookUrl={webhookUrl} hookUrls={hookUrls} onClose={() => setOpen(false)} />}
    </div>
  );
}
