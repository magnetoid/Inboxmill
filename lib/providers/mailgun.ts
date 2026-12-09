import { base, call, failure, fromLine, verifyWith } from "./api";
import type { MailgunInput, MailProvider, Sender } from "./types";

const url = (region: string) => base("MAILGUN_API_BASE", region === "eu" ? "https://api.eu.mailgun.net" : "https://api.mailgun.net");

/** Mailgun's ids come in angle brackets when sending and without them in its reports. They are kept without. */
export const bare = (id: string) => id.trim().replace(/^<|>$/g, "");

export function createMailgunProvider(cfg: MailgunInput, sender: Sender): MailProvider {
  const auth = { authorization: `Basic ${Buffer.from(`api:${cfg.apiKey}`).toString("base64")}` };
  const domain = encodeURIComponent(cfg.domain);
  return {
    async send(email) {
      const form = new URLSearchParams({ from: fromLine(sender.fromName, sender.fromEmail), to: email.to, subject: email.subject, html: email.html, text: email.text, "o:tracking": "no" });
      for (const [k, v] of Object.entries(email.headers)) form.set(`h:${k}`, v);
      const r = await call(`${url(cfg.region)}/v3/${domain}/messages`, { headers: { ...auth, "content-type": "application/x-www-form-urlencoded" }, body: form.toString() });
      const id = !("lost" in r) && r.status === 200 && (r.data as { id?: string } | null)?.id;
      if (id) return { ok: true, messageId: bare(id) };
      // 402: the account needs paying; 404: the sending domain is not on this account.
      return failure("Mailgun", r, (x) => x.status === 402 || x.status === 404);
    },
    verify: () => verifyWith("Mailgun", `${url(cfg.region)}/v3/domains/${domain}`, auth),
  };
}
