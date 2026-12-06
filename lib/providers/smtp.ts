import nodemailer from "nodemailer";
import type { MailProvider, Sender, SmtpInput } from "./types";
import { errorText } from "./types";

import type { SendResult } from "./types";

type SmtpError = Error & { responseCode?: number; code?: string; command?: string };

/**
 * 5xx replies about a recipient are permanent; 4xx replies and connection problems are worth retrying.
 * A refused login or sender is our problem, not the recipient's. A dead line with no reply after the
 * message was transmitted means nobody knows whether it was accepted.
 */
export function classifySmtpError(e: SmtpError): Extract<SendResult, { ok: false }> {
  const error = errorText(e);
  const code = e.responseCode;
  const fiveXX = typeof code === "number" && code >= 500 && code < 600;
  if (e.code === "EAUTH" || code === 530 || code === 534 || code === 535 || (fiveXX && (e.command === "MAIL FROM" || /^AUTH/.test(e.command ?? ""))))
    return { ok: false, permanent: false, error, scope: "account" };
  // The line closed or went silent in the middle of a session, with no reply to go by. (A server that
  // cannot be reached at all gives a different error and is simply retried.)
  const cutOff = e.command === "DATA" || e.message === "Connection closed unexpectedly" || e.message === "Timeout";
  if (typeof code !== "number" && cutOff) return { ok: false, permanent: false, error, scope: "unknown" };
  return { ok: false, permanent: fiveXX, error };
}

export function createSmtpProvider(cfg: SmtpInput, sender: Sender, opts: { keepOpen?: boolean } = {}): MailProvider {
  const transport = nodemailer.createTransport({
    // A campaign run keeps one connection open instead of logging in again for every email.
    ...(opts.keepOpen ? { pool: true, maxConnections: 1, maxMessages: Infinity } : {}),
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: cfg.user ? { user: cfg.user, pass: cfg.password } : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });
  return {
    async send(email) {
      try {
        const info = await transport.sendMail({
          from: { name: sender.fromName, address: sender.fromEmail },
          to: email.to,
          subject: email.subject,
          html: email.html,
          text: email.text,
          headers: email.headers,
        });
        return { ok: true, messageId: info.messageId };
      } catch (e) {
        return classifySmtpError(e as SmtpError);
      }
    },
    close() {
      transport.close();
    },
    async verify() {
      try {
        await transport.verify();
        return { ok: true };
      } catch (e) {
        return { ok: false, error: errorText(e) };
      }
    },
  };
}
