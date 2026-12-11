import { base, call, failure, verifyWith } from "./api";
import type { MailProvider, SendgridInput, Sender } from "./types";

const url = () => base("SENDGRID_API_BASE", "https://api.sendgrid.com");

export function createSendgridProvider(cfg: SendgridInput, sender: Sender): MailProvider {
  const headers = { authorization: `Bearer ${cfg.apiKey}`, "content-type": "application/json" };
  return {
    async send(email) {
      const r = await call(`${url()}/v3/mail/send`, {
        headers,
        body: JSON.stringify({
          personalizations: [{ to: [{ email: email.to }] }],
          from: { email: sender.fromEmail, ...(sender.fromName ? { name: sender.fromName } : {}) },
          subject: email.subject,
          content: [{ type: "text/plain", value: email.text }, { type: "text/html", value: email.html }],
          headers: email.headers,
          tracking_settings: { click_tracking: { enable: false }, open_tracking: { enable: false }, subscription_tracking: { enable: false } },
        }),
      });
      // Accepted with an empty body; the id is in a header and starts every id in SendGrid's reports.
      const id = !("lost" in r) && r.status >= 200 && r.status < 300 && r.readable && r.headers.get("x-message-id");
      if (id) return { ok: true, messageId: id };
      return failure("SendGrid", r);
    },
    verify: () => verifyWith("SendGrid", `${url()}/v3/scopes`, headers, (r) => r.status === 200 && ((r.data as { scopes?: string[] } | null)?.scopes ?? []).includes("mail.send")),
  };
}
