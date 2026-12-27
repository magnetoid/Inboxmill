<div align="center">

<img src="docs/banner.svg" alt="Inboxmill" width="880" />

# Inboxmill

**Open-source newsletters on your own server, with email flows, signup forms, texts and social posts.**

For writers, clubs, studios, makers and shops: anyone who writes to a list.<br />
A self-hosted alternative to Mailchimp, Klaviyo and Omnisend.

[![Licence: AGPL-3.0](https://img.shields.io/badge/licence-AGPL--3.0-1f3fd9)](LICENSE)
[![Checks](https://github.com/magnetoid/Inboxmill/actions/workflows/checks.yml/badge.svg?branch=main)](https://github.com/magnetoid/Inboxmill/actions/workflows/checks.yml)
![Self-hosted with Docker](https://img.shields.io/badge/self--hosted-Docker-0f1b3d)

[Quick start](#quick-start) · [What it does](#what-it-does) · [First hour](#your-first-hour) · [Guides](#guides) · [AI agents and API](#ai-agents-and-api) · [Development](#development)

<br />

<img src="docs/screenshots/email-editor.png" alt="The email editor: an email on the left, the chosen block's settings beside it" width="880" />

</div>

## Why Inboxmill

- **It is yours.** Your contacts and reports stay on your server. There is no price per contact.
- **You choose who delivers.** SMTP, Amazon SES, Postmark, Resend, Mailgun or SendGrid for email, Twilio for texts.
- **It starts as a newsletter app.** A shop is an optional extra. Connect one, and its orders and products appear in filters, flows, emails and reports.
- **AI agents can help, and you decide.** An agent can prepare almost anything. Nothing is sent, posted or spent until you approve it.

## What it does

| | |
|---|---|
| **Write** | Drag blocks into an email and write in place. Start from eight designs or your own templates, add ready sections, and drop pictures in from your computer. Columns, countdowns, questions, blog posts and saved blocks, with your brand's look. |
| **Send** | Email, SMS and WhatsApp campaigns in three steps. A/B tests, topics people choose, each person's best time, test sends, and a check for mistakes before anything goes out. |
| **Automate** | Flows that run by themselves: a welcome, a birthday, your own events, or an order. Start from a ready-made one, then add waits, conditions, branches and tests. |
| **Grow** | Popups, bars, embedded forms and quizzes from one script tag, and landing pages Inboxmill hosts for you. |
| **Know your people** | Tags, fields, CSV import, and filters on what people did, read and agreed to. Janus, the built-in assistant, can write a filter from a sentence. |
| **Post** | Write once for eleven social networks through Zernio. A calendar, an inbox for comments and messages, and paid boosts. |
| **Stay out of spam** | SPF, DKIM and DMARC checks, a warm-up for new addresses, one-click unsubscribe, and automatic stops after bounces and complaints. |
| **See what worked** | Reports you arrange yourself, a click map for each email, CSV downloads, and the week in an email. |
| **Work together** | Invite admins, editors and viewers. Editors prepare, and the owner and admins send. Separate workspaces for separate lists. The app speaks English, Serbian and German. |

**With a shop** (WooCommerce, Shopify, Vendure, Medusa or Payload) you also get abandoned carts and order emails, products picked for each person, discount codes, product reviews, wish lists and a customer page, revenue for each campaign, and predictions of who will buy again.

## A look around

Taken from the real app during its automated browser tests, with a made-up tea shop.

<table>
<tr>
<td width="50%" valign="top"><img src="docs/screenshots/email-designs.png" alt="Newsletter designs to choose from, each with a small picture" /><br /><b>Designs.</b> Each one is drawn in your brand's look.</td>
<td width="50%" valign="top"><img src="docs/screenshots/flow-editor.png" alt="A welcome flow with an email step and an SMS step" /><br /><b>Flows.</b> An email, then an SMS for people who agreed to texts.</td>
</tr>
<tr>
<td valign="top"><img src="docs/screenshots/form-editor.png" alt="The form editor with a live preview of a popup" /><br /><b>Forms.</b> Design a popup and try the real thing in the preview.</td>
<td valign="top"><img src="docs/screenshots/reports.png" alt="Reports with emails sent, opened and clicked" /><br /><b>Reports.</b> What you sent, and what came of it.</td>
</tr>
<tr>
<td valign="top"><img src="docs/screenshots/social-calendar.png" alt="The social calendar with a published and a scheduled post" /><br /><b>Social calendar.</b> What went out and what is planned.</td>
<td valign="top"><img src="docs/screenshots/settings-request-review.png" alt="An agent's request to change the mail provider, waiting for approval" /><br /><b>Approvals.</b> An agent asked for a change. It waits for you.</td>
</tr>
</table>

## Quick start

You need Docker with Compose.

```bash
git clone https://github.com/magnetoid/Inboxmill.git
cd Inboxmill
cp .env.example .env
# open .env and set APP_URL, APP_SECRET and POSTGRES_PASSWORD (the file says how)
docker compose up -d --build
```

Open the address you set as `APP_URL` (http://localhost:3000 by default) and create the owner account.

The app answers only on the computer it runs on. To open it from elsewhere without a reverse proxy, for example at `http://your-server:3000`, set `APP_BIND=0.0.0.0` in `.env` too.

This starts the web app, the worker that does imports and sending, Postgres, and [Mailpit](https://mailpit.axllent.org), which catches email so you can try everything without sending real mail. In Settings, choose SMTP with server `mailpit` and port `1025`, and read the caught mail at http://localhost:8025.

<details>
<summary><b>Before you send to real people</b></summary>

<br />

- Put Inboxmill behind HTTPS and set `APP_URL` to that public address. Links in your emails point there. A reverse proxy on the same server passes requests to `127.0.0.1:3000`; one that runs in Docker joins the app's network and uses `app:3000`.
- Leave `APP_BIND` out of `.env` once the proxy works. Otherwise people can go around it to port 3000, without HTTPS.
- Keep `APP_SECRET` safe and unchanged. It encrypts your provider keys and signs every link.
- Make backups, and keep them on another computer. → [Back up, restore, upgrade](#back-up-restore-upgrade)
- Add your [sending domain](docs/mail-providers.md#sending-domains) and fix what the check reports.

</details>

<details>
<summary><b>One container instead of Compose (Coolify and similar hosts)</b></summary>

<br />

Build the `Dockerfile`, give the app a Postgres 16 database, and set four values: `DATABASE_URL`, `APP_URL`, `APP_SECRET`, and `WORKER_IN_APP=1`, which runs the worker inside the web app's container. The app listens on port 3000. Give `/data` permanent storage, or uploaded media is lost at the next deploy.

The image checks its own health at `/api/health`: 200 when the app and its database answer, 503 when they do not. If your host asks for a health check address, use that one.

</details>

<details>
<summary><b>Many workspaces, and your own Postgres</b></summary>

<br />

Every workspace is a Postgres database with its own connections. When busy, one uses up to 14, and the main workspace up to 40; idle ones use far fewer. Compose starts Postgres with room for 300, enough for about 18 busy workspaces. With a Postgres of your own, raise `max_connections` as you add workspaces: the usual 100 is enough for about 4 busy ones.

</details>

## Back up, restore, upgrade

Three things make a full backup: the databases, the uploaded media, and `.env`. Run these in the `Inboxmill` folder:

```bash
mkdir -p ../inboxmill-backup
docker compose exec -T postgres pg_dumpall -U inboxmill --clean --if-exists | gzip > ../inboxmill-backup/db.sql.gz
docker compose exec -T app tar -C /data -czf - . > ../inboxmill-backup/media.tar.gz
cp .env ../inboxmill-backup/env
gunzip -c ../inboxmill-backup/db.sql.gz | tail -n 5     # must say "database cluster dump complete"
```

Each workspace is a database of its own, and `pg_dumpall` takes them all; `pg_dump` takes only one. Without the `APP_SECRET` in `.env`, saved provider keys cannot be read and links in sent emails stop working. The folder holds your contacts and your secrets, so copy it somewhere safe, on another computer.

**Restore.** On a new server, get the code as in [Quick start](#quick-start), but copy your saved `env` file to `.env` instead of making a new one. On a server that already runs Inboxmill, the databases in the backup replace the ones there now.

```bash
docker compose build
docker compose stop app worker
docker compose up -d --wait postgres
gunzip -c ../inboxmill-backup/db.sql.gz | docker compose exec -T postgres psql -q -U inboxmill -d postgres
docker compose run --rm -T --no-deps app tar -C /data -xzf - < ../inboxmill-backup/media.tar.gz
docker compose up -d app
```

Two errors are normal: "current user cannot be dropped" and "role "inboxmill" already exists". Now open the app before you start the worker. It knows only what the backup knows: a campaign or flow email that went out after the backup looks unsent, and would go out again. Pause or cancel those, then start the worker with `docker compose up -d`.

**Upgrade.** Make a backup first, then:

```bash
git pull
docker compose up -d --build
```

The app brings the databases up to date when it starts, and the worker waits for it. `docker compose ps` shows the app as healthy when it is done. There is no way back to an older version except restoring the backup.

With one container instead of Compose, back up your Postgres server with `pg_dumpall`, the `/data` storage and the four values, then deploy again.

## Your first hour

1. **Connect a mail provider.** Settings → **Mail provider** → **Connect a provider**, then **Send a test email to me**. → [Mail providers](docs/mail-providers.md)
2. **Add your business name and postal address.** Settings → **Brand**. They go under every email, and campaigns cannot be sent without them.
3. **Check your sending domain.** Settings → **Sending domains** → **Add a domain**, then fix what the check reports. → [Sending domains](docs/mail-providers.md#sending-domains)
4. **Bring in your contacts.** Audience → **Import CSV**, up to 20 MB. Importing the same file again updates people instead of doubling them.
5. **Let people sign up.** Forms → **New form**, then paste one script tag into your site. No site? Choose **New page** for a landing page. → [Forms and landing pages](docs/website.md)

   ```html
   <script async src="https://your-address/s.js"></script>
   ```

6. **Send your first newsletter.** Campaigns → **New campaign**: set it up, design it, check it and send. → [Campaigns](docs/campaigns.md)
7. **Welcome new people automatically.** Flows → **Ready-made flows** → **Welcome**. → [Flows](docs/flows.md)

Do you sell online? Settings → **Shop** → **Connect a shop**. → [Shop](docs/shop.md)

<details>
<summary><b>When something is not right</b></summary>

<br />

**The app does not open from another computer, or your proxy shows a 502 after an update.** Docker now opens port 3000 only to the server itself. A proxy on the server passes requests to `127.0.0.1:3000`. A proxy that runs in Docker must join the app's network and use `app:3000`. Without a proxy, set `APP_BIND=0.0.0.0` in `.env`. Then run `docker compose up -d` again.

**No email arrives.** Check that the worker is running (`docker compose ps`): it does all the sending. Then press **Send a test email to me** in Settings; the provider's own error shows there.

**A campaign stopped by itself.** Inboxmill stops when the provider refuses you as a sender, or after many failures in a row, and says why on the campaign's page. Fix the provider, then press **Resume**. Nobody gets the email twice.

**An email shows "not confirmed".** The line to the provider broke after the email was handed over, so it may have gone out. Inboxmill never sends such an email again by itself.

**Links in emails point to localhost.** Set `APP_URL` to your public https address and restart.

**Texts go out late.** SMS, WhatsApp and browser notifications wait for the morning in your customers' time zone. → [Channels](docs/channels.md)

**People who bought are not in my audience.** Buying is not agreeing to marketing email. An order is joined to a contact once that person subscribes.

**I changed `APP_SECRET` and nothing works.** It encrypts saved keys and signs links. Put the old value back, or enter your provider keys again.

**I forgot my password and no email works yet.** Run `docker compose exec app ./node_modules/.bin/tsx scripts/reset-password.ts you@example.com` on the server and type a new one.

</details>

## Guides

| Topic | Guides |
|---|---|
| **Writing and sending** | [Campaigns and the email editor](docs/campaigns.md) · [Flows](docs/flows.md) · [SMS, WhatsApp and browser notifications](docs/channels.md) · [Social posts](docs/social.md) |
| **Growing and measuring** | [Forms, landing pages and tracking](docs/website.md) · [Reports](docs/reports.md) · [Ad audiences](docs/ads.md) |
| **Setting up** | [Mail providers and sending domains](docs/mail-providers.md) · [Janus, the assistant](docs/janus.md) |
| **With a shop** | [Connecting it](docs/shop.md) · [Product reviews](docs/reviews.md) · [Customer page and wish lists](docs/customer-page.md) · [Predictions](docs/predictions.md) |
| **For developers** | [AI agents](docs/ai-agents.md) · [REST API and webhooks](docs/api.md) |

## AI agents and API

Inboxmill has a built-in [MCP](https://modelcontextprotocol.io) server with 87 tools, so an agent such as Claude Code can work in it. Make a key in Settings → **Agent and API access**, then:

```bash
claude mcp add --transport http inboxmill https://your-address/api/mcp --header "Authorization: Bearer <key>"
```

| An agent can | Only you can |
|---|---|
| Read contacts, campaigns, flows and reports | Approve a send, and the exact people who get it |
| Write draft campaigns, filters, flows, forms and posts | Turn on a flow, a form or a landing page |
| Suggest replies to comments, messages and reviews | Let a post, a reply or a paid boost go out |
| Ask to change a connection | See or enter keys and passwords, and delete things |

Every call is kept in a log for 90 days, and a key can be revoked at once. → [Agents guide](docs/ai-agents.md)

The same keys open a REST API, under the same rules. Signed webhooks tell your own systems when someone subscribes, leaves or fills in a form. → [API guide](docs/api.md)

```bash
curl -X POST https://your-address/api/v1/events -H "Authorization: Bearer <key>" -H "Content-Type: application/json" \
  -d '{"email": "ana@example.com", "name": "Started trial"}'
```

## Where it stands

Version 0.1, under active development. Some parts are tested only against stand-ins, not yet with real accounts: social posts through Zernio, sending through Postmark, Resend, Mailgun and SendGrid, and the Shopify, Vendure, Medusa and Payload shops. If you try one, please [say how it went](https://github.com/magnetoid/Inboxmill/issues).

## Development

You need Node 22 or newer, pnpm and Postgres 16.

```bash
pnpm install
createdb inboxmill_dev
cp .env.example .env.local   # set APP_SECRET; POSTGRES_PASSWORD is not needed here
pnpm db:migrate
pnpm dev                     # the web app, http://localhost:3000
pnpm worker                  # in a second terminal: imports and sending
```

`pnpm exec tsx scripts/make-contacts-csv.ts 1000 > contacts.csv` makes a file of test contacts.

```bash
createdb inboxmill_test
pnpm exec tsc --noEmit                  # types
pnpm exec tsx scripts/check-i18n.ts     # every text has its translations
pnpm test                               # unit and database tests
pnpm exec playwright install chromium   # once
pnpm e2e                                # the app in a browser
```

The tests empty the `inboxmill_test` database. Every outside service is replaced by a stand-in, so no real mail, text or post goes out. GitHub runs the same checks on each pull request.

Built with Next.js, React, Tailwind CSS, Postgres, Drizzle, pg-boss and Better Auth.

## Licence

[AGPL-3.0](LICENSE). You can use, change and host Inboxmill freely. If you offer a changed version to others as a service, you must publish your changes under the same licence.
