export type OutgoingEmail = {
  to: string;
  subject: string;
  html: string;
  text: string;
  headers: Record<string, string>;
};

/**
 * A failure is about one recipient unless `scope` says otherwise:
 * "account" - the provider refuses us as a sender (login, quota, suspended); nobody else will get through either.
 * "unknown" - the line died after the message was handed over; it may or may not have gone out.
 */
export type SendResult =
  | { ok: true; messageId: string }
  | { ok: false; permanent: boolean; error: string; scope?: "account" | "unknown"; /** The server says there is no such mailbox. */ recipient?: true };

export interface MailProvider {
  send(email: OutgoingEmail): Promise<SendResult>;
  verify(): Promise<{ ok: true } | { ok: false; error: string }>;
  /** Releases connections kept open between sends. */
  close?(): void;
}

export type SmtpInput = { kind: "smtp"; host: string; port: number; secure: boolean; user: string; password: string };
export type SesInput = { kind: "ses"; region: string; accessKeyId: string; secretAccessKey: string; configurationSet?: string };
export type PostmarkInput = { kind: "postmark"; serverToken: string; messageStream: string };
export type ResendInput = { kind: "resend"; apiKey: string };
export type MailgunInput = { kind: "mailgun"; domain: string; region: "us" | "eu"; apiKey: string };
export type SendgridInput = { kind: "sendgrid"; apiKey: string };
export type ProviderInput = SmtpInput | SesInput | PostmarkInput | ResendInput | MailgunInput | SendgridInput;
export type ProviderKind = ProviderInput["kind"];

export type Sender = { fromName: string; fromEmail: string };

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500);
