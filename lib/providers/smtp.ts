import nodemailer from "nodemailer";
import type { MailProvider, Sender, SmtpInput } from "./types";
import { errorText } from "./types";

type SmtpError = Error & { responseCode?: number; code?: string };

/** 5xx replies are permanent; 4xx replies and connection problems are worth retrying. */
function isPermanent(e: SmtpError) {
  return typeof e.responseCode === "number" && e.responseCode >= 500 && e.responseCode < 600;
}

export function createSmtpProvider(cfg: SmtpInput, sender: Sender): MailProvider {
  const transport = nodemailer.createTransport({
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
        return { ok: false, permanent: isPermanent(e as SmtpError), error: errorText(e) };
      }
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
