import { SESv2Client, SendEmailCommand, GetAccountCommand } from "@aws-sdk/client-sesv2";
import MailComposer from "nodemailer/lib/mail-composer";
import type { MailProvider, Sender, SendResult, SesInput } from "./types";
import { errorText } from "./types";

type Client = { send(cmd: unknown): Promise<unknown> };
type AwsError = Error & { $metadata?: { httpStatusCode?: number } };

const PERMANENT = new Set(["MessageRejected", "BadRequestException", "NotFoundException"]);

/** Amazon refuses us as a sender: retrying, or going on to the next person, cannot help. */
const ACCOUNT = new Set([
  "AccountSuspendedException", "SendingPausedException", "MailFromDomainNotVerifiedException", "LimitExceededException",
  "AccessDeniedException", "UnrecognizedClientException", "InvalidClientTokenId", "SignatureDoesNotMatch", "InvalidSignatureException",
]);
/** The request may have reached Amazon before the line died. */
const UNKNOWN = new Set(["TimeoutError", "RequestTimeout", "ECONNRESET", "EPIPE"]);

/** Throttling and server errors are temporary; a rejected message is not. */
function classify(e: AwsError & { code?: string }): Extract<SendResult, { ok: false }> {
  const error = errorText(e);
  if (ACCOUNT.has(e.name) || /not verified/i.test(e.message)) return { ok: false, permanent: false, error, scope: "account" };
  if (UNKNOWN.has(e.name) || UNKNOWN.has(e.code ?? "") || /socket hang up|timed? ?out/i.test(e.message)) return { ok: false, permanent: false, error, scope: "unknown" };
  return { ok: false, permanent: PERMANENT.has(e.name), error };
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
        return classify(e as AwsError);
      }
    },
    async verify() {
      try {
        await ses.send(new GetAccountCommand({}));
        return { ok: true };
      } catch (e) {
        // The key is genuine, it just may not read the account: a key that may only send is enough.
        if ((e as AwsError).name === "AccessDeniedException") return { ok: true };
        return { ok: false, error: errorText(e) };
      }
    },
  };
}
