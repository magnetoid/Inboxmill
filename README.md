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
- **AI agents (MCP server)**: an agent with an access key can read your audience and reports and prepare campaigns. It can never send: you approve each send.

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

## Let an AI agent work in Inboxmill

Inboxmill has a built-in [MCP](https://modelcontextprotocol.io) server, so an AI agent such as Claude Code can work in it the way you do in the screens.

**What an agent can do**

- Read: contacts, tags, saved filters, campaigns, previews and reports.
- Prepare (if the key allows it): add or update one contact at a time, set tags, unsubscribe someone, save filters, write and change draft campaigns, send a test email to you, pause a campaign that is sending, and cancel a schedule.
- Ask for a send. The campaign then waits under **Campaigns → Waiting for approval** and cannot be changed by anyone until you answer.

**What an agent cannot do**

- Send to real people. Every send needs your approval, and you approve the exact people: the recipient list is fixed at the moment you approve.
- Delete anything, import a file, re-subscribe someone, resume a paused campaign, or change settings, keys or the mail provider.
- Add a new person without stating that they agreed to get email. The contact's page shows which key added them.

**Connect an agent**

1. Settings → **Agent access** → **Create a key**. Give it a name and choose **Read only** or **Read and prepare**.
2. Copy the key. It is shown once; Inboxmill stores only a fingerprint of it.
3. Give the agent the address `https://your-address/api/mcp` and the key as a bearer token. For Claude Code:

```bash
claude mcp add --transport http inboxmill https://your-address/api/mcp --header "Authorization: Bearer <key>"
```

Any MCP client that can send a request header works the same way. Clients that only accept OAuth sign-in are not supported.

**Keeping watch**

- Settings → Agent access → **Activity** lists every call each key made in the last 90 days.
- **Revoke** stops a key at once. Sends it asked for that you have not approved go back to drafts.
- Each key may make 120 requests a minute.
- Use HTTPS: the key travels in every request.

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
pnpm e2e                                # full run in a browser: set up, import, send, track, unsubscribe, agent asks, owner approves
```

The tests use the `inboxmill_test` database and empty it. They send mail only to a fake SMTP server inside the test.

## Built with

Next.js, React, Tailwind CSS, Postgres, Drizzle, pg-boss, Better Auth.

## Licence

[AGPL-3.0](LICENSE). You can use, change and host Inboxmill freely. If you offer a changed version to others as a service, you must publish your changes under the same licence.
