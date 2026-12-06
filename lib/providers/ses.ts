import { SESv2Client, SendEmailCommand, GetAccountCommand } from "@aws-sdk/client-sesv2";
import MailComposer from "nodemailer/lib/mail-composer";
import type { MailProvider, Sender, SesInput } from "./types";
import { errorText } from "./types";

type Client = { send(cmd: unknown): Promise<unknown> };
type AwsError = Error & { $metadata?: { httpStatusCode?: number } };

const PERMANENT = new Set(["MessageRejected", "MailFromDomainNotVerifiedException", "AccountSuspendedException", "SendingPausedException", "BadRequestException", "NotFoundException"]);

/** Throttling and server errors are temporary; a rejected message or unverified address is not. */
function isPermanent(e: AwsError) {
  if (PERMANENT.has(e.name)) return true;
  if (/not verified/i.test(e.message)) return true;
  return false;
}

export function createSesProvider(cfg: SesInput, sender: Sender, client?: Client): MailProvider {
  const ses: Client =
    client ?? new SESv2Client({ region: cfg.region, credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey } });
  return {
    async send(email) {
      try {
        // Raw content, so our own headers (List-Unsubscribe and friends) reach the inbox untouched.
        const raw = await new MailComposer({
          from: { name: sender.fromName, address: sender.fromEmail },
          to: email.to,
          subject: email.subject,
          html: email.html,
          text: email.text,
          headers: email.headers,
        })
          .compile()
          .build();
        const out = (await ses.send(
          new SendEmailCommand({
            Content: { Raw: { Data: raw } },
            Destination: { ToAddresses: [email.to] },
            ConfigurationSetName: cfg.configurationSet || undefined,
          }),
        )) as { MessageId?: string };
        return { ok: true, messageId: out.MessageId ?? "" };
      } catch (e) {
        return { ok: false, permanent: isPermanent(e as AwsError), error: errorText(e) };
      }
    },
    async verify() {
      try {
        await ses.send(new GetAccountCommand({}));
        return { ok: true };
      } catch (e) {
        return { ok: false, error: errorText(e) };
      }
    },
  };
}
