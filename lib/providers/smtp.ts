import nodemailer from "nodemailer";
import type { MailProvider, Sender, SmtpInput } from "./types";
import { errorText } from "./types";

import type { SendResult } from "./types";

type SmtpError = Error & { responseCode?: number; code?: string; command?: string; response?: string; /** The refused addresses. */ rejected?: string[] };

/** Words of a refusal that is about the sender, a limit, our server or their rules, or that holds only for now. Many servers hold those back until RCPT TO. */
const NOT_THEM =
  /sender|envelope|\bfrom\b|return[- ]?(?:path|address)|\byour\b|tempor|current|try again|\bre-?try|later|suspend|maintenance|spf|dkim|dmarc|verif|auth|log ?in|\bips?\b|dns|helo|ehlo|reverse|client|limit|exceed|too many|per (?:hour|day|minute)|relay(?! recipient)|rcpthosts|block|black|deny|denied|policy|prohibit|spam|reputation|not allowed|not permitted|quota|full/i;
/** Words that say the mailbox is not there, from servers that give no detailed code. */
const GONE =
  /\bno such (?:local |email |e-mail )?(?:user|mailbox|recipient|account|address|person)|(?:user|mailbox|recipient|account|address)\b.{0,40}\b(?:unknown|unavailable|invalid|not (?:found|local|known)|(?:does ?n[o']t|not) exist)|\b(?:unknown|invalid|non-?existent) (?:local |email |e-mail )?(?:user|mailbox|recipient|account|address)/i;
/**
 * The mailbox does not exist. That blocks the address for good, so it takes a clear word for it: a detailed code (5.1.1),
 * or plain text. In doubt it is not the mailbox. 5.1.0 can be anything, 5.1.7 and 5.1.8 are about the sender's address.
 */
function noSuchMailbox(e: SmtpError, error: string): boolean {
  if (e.command !== "RCPT TO" || ![550, 551, 553].includes(e.responseCode ?? 0)) return false;
  const said = e.response ?? error;
  // A reply that names an address, but not theirs, is about someone else: mostly the sender.
  const named = said.toLowerCase().match(/[^\s<>"'(),;:]+@[^\s<>"'(),;:]+/g);
  if (named && e.rejected && !e.rejected.some((to) => named.includes(to.toLowerCase()))) return false;
  // Without the address, which may hold any word, and without mistaking an IP address for a code.
  const reply = said.replace(/\S*@\S*/g, "");
  const detail = reply.match(/(?<![\d.])5\.\d{1,3}\.\d{1,3}(?!\.?\d)/)?.[0];
  if (NOT_THEM.test(reply)) return false;
  return detail && detail !== "5.1.0" ? /^5\.1\.(?![78]$)/.test(detail) : GONE.test(reply);
}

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
  return { ok: false, permanent: fiveXX, error, ...(noSuchMailbox(e, error) ? { recipient: true as const } : {}) };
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
