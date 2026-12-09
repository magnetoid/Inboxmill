import { base, call, failure, fromLine, verifyWith } from "./api";
import type { MailProvider, PostmarkInput, Sender } from "./types";

const url = () => base("POSTMARK_API_BASE", "https://api.postmarkapp.com");
/** Postmark error codes that mean it refuses us as a sender: bad token, unconfirmed sender, sending not allowed, account pending, no such stream. */
const ACCOUNT = new Set([10, 400, 401, 405, 412, 1235]);

export function createPostmarkProvider(cfg: PostmarkInput, sender: Sender): MailProvider {
  const headers = { "x-postmark-server-token": cfg.serverToken, "content-type": "application/json" };
  return {
    async send(email) {
      const r = await call(`${url()}/email`, {
        headers,
        body: JSON.stringify({
          From: fromLine(sender.fromName, sender.fromEmail),
          To: email.to,
          Subject: email.subject,
          HtmlBody: email.html,
          TextBody: email.text,
          Headers: Object.entries(email.headers).map(([Name, Value]) => ({ Name, Value })),
          MessageStream: cfg.messageStream || "broadcast",
          // Inboxmill counts opens and clicks itself.
          TrackOpens: false,
          TrackLinks: "None",
        }),
      });
      const id = !("lost" in r) && r.status === 200 && (r.data as { MessageID?: string } | null)?.MessageID;
      if (id) return { ok: true, messageId: id };
      return failure("Postmark", r, (x) => ACCOUNT.has(Number((x.data as { ErrorCode?: number } | null)?.ErrorCode)));
    },
    verify: () => verifyWith("Postmark", `${url()}/server`, headers),
  };
}
