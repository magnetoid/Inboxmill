export type OutgoingEmail = {
  to: string;
  subject: string;
  html: string;
  text: string;
  headers: Record<string, string>;
};

export type SendResult = { ok: true; messageId: string } | { ok: false; permanent: boolean; error: string };

export interface MailProvider {
  send(email: OutgoingEmail): Promise<SendResult>;
  verify(): Promise<{ ok: true } | { ok: false; error: string }>;
}

export type SmtpInput = { kind: "smtp"; host: string; port: number; secure: boolean; user: string; password: string };
export type SesInput = { kind: "ses"; region: string; accessKeyId: string; secretAccessKey: string; configurationSet?: string };
export type ProviderInput = SmtpInput | SesInput;

export type Sender = { fromName: string; fromEmail: string };

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500);
