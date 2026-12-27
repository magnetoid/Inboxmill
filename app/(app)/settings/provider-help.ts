import type { ProviderKind, SendResult } from "@/lib/providers/types";
import { m, type T } from "@/lib/i18n/translate";

/** What to look at when a provider does not accept the saved details, in the words of the dialog's own fields. */
const CHECK: Record<ProviderKind, string> = {
  smtp: m("Check the server, the port, the username and the password."),
  ses: m("Check the region, the access key ID and the secret access key."),
  postmark: m("Check the server API token and the message stream."),
  resend: m("Check the API key."),
  mailgun: m("Check the sending domain, the region and the API key."),
  sendgrid: m("Check the API key."),
};

const answer = (t: T, error: string) => t("The answer was: {error}", { error: t(error) });

/** After "The check failed." or the like: where to look, then what came back. */
export const checkHelp = (t: T, kind: ProviderKind, error: string) => `${t(CHECK[kind])} ${answer(t, error)}`;

/** Why a test email did not go out and what to do about it, then what came back. */
export function testHelp(t: T, kind: ProviderKind, r: Extract<SendResult, { ok: false }>): string {
  const from = t("Look at the from address too: it must be one your provider lets you use.");
  const parts =
    r.scope === "account"
      ? [t("Your mail provider refused to send for you."), t(CHECK[kind]), from]
      : r.scope === "unknown"
        ? [t("The line broke before your mail provider confirmed the test. It may still arrive, so look in your inbox before you try again."), `${t("If it does not arrive:")} ${t(CHECK[kind])}`]
        : r.permanent
          ? [t("Your mail provider refused the test email."), from]
          : [t("The test could not be sent."), t(CHECK[kind]), t("If all of that is right, try again in a few minutes.")];
  return [...parts, answer(t, r.error)].join(" ");
}
