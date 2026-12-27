import { getConnection, noteError, saveConnection } from "@/lib/connectors/store";
import { decryptSecret } from "@/lib/crypto";
import { createSmtpProvider } from "./smtp";
import { createSesProvider } from "./ses";
import { createPostmarkProvider } from "./postmark";
import { createResendProvider } from "./resend";
import { createMailgunProvider } from "./mailgun";
import { createSendgridProvider } from "./sendgrid";
import type { MailProvider, ProviderInput, ProviderKind, Sender } from "./types";
import { m } from "@/lib/i18n/translate";

export type { MailProvider, OutgoingEmail, ProviderInput, ProviderKind, SendResult } from "./types";

type SaveInput = ProviderInput & { fromName: string; fromEmail: string; ratePerSecond: number };
type Config = Record<string, never>;

/** For each provider: which field is the secret, what is safe to show, and how to talk to it. */
const KINDS: { [K in ProviderKind]: { label: string; secret: string; missing: string; shown: string[]; make(c: Config, secret: string, sender: Sender, keepOpen: boolean): MailProvider } } = {
  smtp: { label: "SMTP", secret: "password", missing: m("Enter the SMTP password."), shown: ["host", "port", "secure", "user"], make: (c, password, s, keepOpen) => createSmtpProvider({ kind: "smtp", host: c.host, port: c.port, secure: c.secure, user: c.user, password }, s, { keepOpen }) },
  ses: { label: "Amazon SES", secret: "secretAccessKey", missing: m("Enter the secret access key."), shown: ["region", "accessKeyId", "configurationSet"], make: (c, secretAccessKey, s) => createSesProvider({ kind: "ses", region: c.region, accessKeyId: c.accessKeyId, secretAccessKey, configurationSet: c.configurationSet }, s) },
  postmark: { label: "Postmark", secret: "serverToken", missing: m("Enter the server token."), shown: ["messageStream"], make: (c, serverToken, s) => createPostmarkProvider({ kind: "postmark", serverToken, messageStream: c.messageStream }, s) },
  resend: { label: "Resend", secret: "apiKey", missing: m("Enter the API key."), shown: [], make: (_, apiKey, s) => createResendProvider({ kind: "resend", apiKey }, s) },
  mailgun: { label: "Mailgun", secret: "apiKey", missing: m("Enter the API key."), shown: ["domain", "region"], make: (c, apiKey, s) => createMailgunProvider({ kind: "mailgun", domain: c.domain, region: c.region, apiKey }, s) },
  sendgrid: { label: "SendGrid", secret: "apiKey", missing: m("Enter the API key."), shown: [], make: (_, apiKey, s) => createSendgridProvider({ kind: "sendgrid", apiKey }, s) },
};
export const PROVIDER_KINDS = Object.keys(KINDS) as ProviderKind[];
export const providerLabel = (k: ProviderKind) => KINDS[k].label;

/**
 * Saves the provider and makes it the active one. An empty password or key keeps
 * the one already saved for the same kind of provider; SMTP with no username saves without one.
 */
export async function saveProvider(input: SaveInput): Promise<void> {
  const k = KINDS[input.kind];
  const values = input as unknown as Record<string, unknown>;
  const plain = String(values[k.secret] ?? "");
  const config = Object.fromEntries(k.shown.map((f) => [f, values[f] ?? ""]));
  await saveConnection({
    kind: "mail",
    connector: input.kind,
    config: { ...config, fromName: input.fromName, fromEmail: input.fromEmail, ratePerSecond: Math.max(1, Math.min(1000, Math.round(input.ratePerSecond))) },
    // An SMTP server with no username needs no login (a local relay, Mailpit).
    secret: plain || (input.kind === "smtp" && !input.user ? "" : null),
    // Bounce reports heard before this change say nothing about the new settings.
    state: {},
    missing: k.missing,
  });
}

export async function getActiveProviderRow() {
  const row = await getConnection("mail");
  if (!row) return null;
  const { fromName, fromEmail, ratePerSecond, ...config } = row.config as { fromName: string; fromEmail: string; ratePerSecond: number } & Record<string, unknown>;
  const heard = row.state.lastNotificationAt;
  return { id: row.id, kind: row.connector as ProviderKind, config, secret: row.secret, fromName, fromEmail, ratePerSecond, lastNotificationAt: typeof heard === "string" ? new Date(heard) : null, lastError: row.lastError };
}

/** After a failed check, the first email that goes out clears it: that proves more than the check did. */
function clearing(provider: MailProvider, id: string, lastError: string): MailProvider {
  let noted = false;
  return {
    ...provider,
    async send(email) {
      const r = await provider.send(email);
      if (r.ok && !noted) {
        noted = true;
        try {
          // Not when the details were saved again meanwhile and failed in their own way.
          if ((await getActiveProviderRow())?.lastError === lastError) await noteError(id, null);
        } catch (e) {
          // The email went out. Nothing here may make it look as if it did not.
          console.error("[mail provider] could not clear the failed check:", e instanceof Error ? e.name : "error");
        }
      }
      return r;
    },
  };
}

/** `keepOpen` reuses one SMTP connection between sends; the caller must call `provider.close()` when done. */
export async function getActiveProvider(opts: { keepOpen?: boolean } = {}): Promise<{ provider: MailProvider; fromName: string; fromEmail: string; ratePerSecond: number; kind: ProviderKind } | null> {
  const row = await getActiveProviderRow();
  if (!row || !KINDS[row.kind]) return null;
  const provider = KINDS[row.kind].make(row.config as Config, decryptSecret(row.secret), { fromName: row.fromName, fromEmail: row.fromEmail }, !!opts.keepOpen);
  return { provider: row.lastError ? clearing(provider, row.id, row.lastError) : provider, kind: row.kind, fromName: row.fromName, fromEmail: row.fromEmail, ratePerSecond: row.ratePerSecond };
}

/**
 * Asks the saved provider whether it accepts the details, for at most `limitMs`. Returns what went wrong, or null. The details stay
 * saved either way: some servers and keys refuse this question and still send.
 */
export async function checkActiveProvider(limitMs = 15_000): Promise<string | null> {
  const row = await getActiveProviderRow();
  const active = await getActiveProvider();
  if (!row || !active) return null;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<{ ok: false; error: string }>((r) => {
    timer = setTimeout(() => r({ ok: false, error: m("The mail provider did not answer in time.") }), limitMs);
  });
  const r = await Promise.race([active.provider.verify(), late]);
  clearTimeout(timer);
  active.provider.close?.();
  const error = r.ok ? null : r.error;
  await noteError(row.id, error);
  return error;
}
