# Mail providers and sending domains

Settings, then **Connect a provider**.

**SMTP**: server, port, username, password, and the name and address to send from. Bounces that arrive later are not detected with plain SMTP. An address the server refuses at once because the mailbox does not exist is marked as bounced and is not emailed again.

**Amazon SES**: region, access key ID and secret access key of an IAM user allowed to call `ses:SendEmail`, and optionally a configuration set. To get bounces and complaints back:

1. Create an SNS topic.
2. Subscribe `https://your-address/api/webhooks/ses` to it over HTTPS. Inboxmill confirms the subscription by itself.
3. In the SES configuration set, send bounce and complaint events to that topic, and enter the configuration set's name in Settings.

Addresses that bounce permanently or complain are put on the suppression list and are not emailed again.

## Postmark, Resend, Mailgun and SendGrid

Choose the service in the same dialog and paste its key:

| Service | What to enter |
|---|---|
| **Postmark** | The server API token, and the message stream (a broadcast stream, `broadcast` by default). |
| **Resend** | An API key. A key that may only send is enough. |
| **Mailgun** | The sending domain, the region (United States or Europe) and an API key. |
| **SendGrid** | An API key that may send mail. |

Inboxmill counts opens and clicks itself, so each service's own tracking is switched off for the emails it sends.

**Bounces and complaints.** The dialog shows an address for the service's webhook settings, with the steps for that service. A hard bounce or a spam complaint puts the address on the suppression list. A soft bounce is only noted, and so is an email that was turned down because of its sender or its words (Postmark calls this “Blocked” or “SpamNotification”), unless Postmark says that it has stopped sending to the address. Keep the address to yourself: it is what lets the service report to Inboxmill.

When you save, Inboxmill asks the provider whether it accepts the details. They are saved either way; if the check fails, the reason is shown and Settings says **Needs a look**. Press **Send a test email to me** to see if sending works: the first email that goes out clears the note.

## Sending domains

Settings → **Sending domains** → **Add a domain**. Enter the part after the @ in your from address. Inboxmill looks up three DNS records, says what to fix, and checks again every day:

- **SPF**: one record, and not one that lets any server send as you.
- **DKIM**: a key under the name your provider gave you. Left empty, Inboxmill looks under the common names.
- **DMARC**: a record at `_dmarc.your-domain`. Gmail and Yahoo require one from bulk senders.

---

[Back to the README](../README.md)
