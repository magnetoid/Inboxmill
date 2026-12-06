# Inboxmill

Open-source email marketing for online shops, on your own server. A self-hosted alternative to Klaviyo and Omnisend.

Your contacts and your sending reputation stay with you: Inboxmill sends through your own SMTP server or your own Amazon SES account.

## What works today

- **One owner account** with sign-in.
- **Audience**: add and edit contacts, tags, extra fields, saved filters, suppression list.
- **CSV import**: up to 20 MB, choose which column is which, re-importing updates people instead of duplicating them.
- **Mail providers**: SMTP or Amazon SES, with a test email.
- **Campaigns**: a block editor (heading, text, image, button, divider, space) or your own HTML, personal fields such as `{{first_name|there}}`, preview, test send, send now or schedule, pause, resume, cancel.
- **Sending that survives a crash**: every email is tracked through its own state, temporary failures are retried, and an email is never sent twice without you asking.
- **Tracking**: opens, clicks, unsubscribe page, one-click unsubscribe header, bounces and complaints from SES.
- **Reports**: per-campaign numbers, clicked links, every recipient's outcome, and real numbers on Home.

## What is a preview

Screens and panels with a **Preview** mark show made-up data for an invented tea shop. They show where Inboxmill is going and do nothing yet: Flows, Forms, Reports, Copilot, shop sales, SMS, push, WhatsApp, sending domains and shop connections.

Next on the list: shop connection and segments, then flows and more channels, then predictions and Copilot.

## Self-hosting with Docker

You need Docker with Compose.

```bash
git clone https://github.com/magnetoid/Inboxmill.git
cd Inboxmill
cp .env.example .env
# open .env and set APP_URL, APP_SECRET and POSTGRES_PASSWORD (the file says how)
docker compose up -d --build
```

Open the address you set as `APP_URL` (http://localhost:3000 by default) and create the owner account.

This starts four things: the web app, the worker that does imports and sending, Postgres, and [Mailpit](https://mailpit.axllent.org), which catches email so you can try everything without sending real mail. To use it, choose SMTP in Settings with server `mailpit` and port `1025`, and read the caught mail at http://localhost:8025.

Before you send to real people:

- Put Inboxmill behind HTTPS and set `APP_URL` to that public address. Links in your emails point there.
- Keep `APP_SECRET` safe and unchanged. It encrypts your provider password and signs every link.
- Back up the `postgres-data` volume.

## Connecting a mail provider

Settings, then **Connect a provider**.

**SMTP**: server, port, username, password, and the name and address to send from. Bounces that arrive later are not detected with plain SMTP.

**Amazon SES**: region, access key ID and secret access key of an IAM user allowed to call `ses:SendEmail`, and optionally a configuration set. To get bounces and complaints back:

1. Create an SNS topic.
2. Subscribe `https://your-address/api/webhooks/ses` to it over HTTPS. Inboxmill confirms the subscription by itself.
3. In the SES configuration set, send bounce and complaint events to that topic, and enter the configuration set's name in Settings.

Addresses that bounce permanently or complain are put on the suppression list and are not emailed again.

## Local development

You need Node 22 or newer, pnpm and Postgres 16.

```bash
pnpm install
createdb inboxmill_dev
cp .env.example .env.local   # set APP_SECRET; POSTGRES_PASSWORD is not needed here
pnpm db:migrate
pnpm dev                     # the web app, http://localhost:3000
pnpm worker                  # in a second terminal: imports and sending
```

Make a file of test contacts:

```bash
pnpm exec tsx scripts/make-contacts-csv.ts 1000 > contacts.csv
```

### Tests

```bash
createdb inboxmill_test
pnpm test                               # unit and database tests
pnpm exec playwright install chromium   # once
pnpm e2e                                # full run in a browser: set up, import, send, track, unsubscribe
```

The tests use the `inboxmill_test` database and empty it. They send mail only to a fake SMTP server inside the test.

## Built with

Next.js, React, Tailwind CSS, Postgres, Drizzle, pg-boss, Better Auth.

## Licence

[AGPL-3.0](LICENSE). You can use, change and host Inboxmill freely. If you offer a changed version to others as a service, you must publish your changes under the same licence.
