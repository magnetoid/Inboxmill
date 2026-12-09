import { base, call, failure, fromLine, verifyWith } from "./api";
import type { MailProvider, ResendInput, Sender } from "./types";

const url = () => base("RESEND_API_BASE", "https://api.resend.com");
const ACCOUNT = new Set(["invalid_from_address", "invalid_api_key", "monthly_quota_exceeded", "daily_quota_exceeded", "missing_api_key"]);

export function createResendProvider(cfg: ResendInput, sender: Sender): MailProvider {
  const headers = { authorization: `Bearer ${cfg.apiKey}`, "content-type": "application/json" };
  return {
    async send(email) {
      const r = await call(`${url()}/emails`, {
        headers,
        body: JSON.stringify({ from: fromLine(sender.fromName, sender.fromEmail), to: [email.to], subject: email.subject, html: email.html, text: email.text, headers: email.headers }),
      });
      const id = !("lost" in r) && r.status >= 200 && r.status < 300 && (r.data as { id?: string } | null)?.id;
      if (id) return { ok: true, messageId: id };
      return failure("Resend", r, (x) => ACCOUNT.has(String((x.data as { name?: string } | null)?.name)));
    },
    // A key that may only send is enough for Inboxmill, and Resend says so with this answer.
    verify: () => verifyWith("Resend", `${url()}/domains`, headers, (r) => (r.status >= 200 && r.status < 300) || (r.data as { name?: string } | null)?.name === "restricted_api_key"),
  };
}
