<div align="center">

<img src="docs/banner.svg" alt="Inboxmill" width="880" />

# Inboxmill

**Open-source newsletters, email, SMS and social posts, on your own server.**

For writers, clubs, studios, makers and shops: anyone who writes to a list. A self-hosted alternative to Mailchimp, Klaviyo and Omnisend. Your contacts, your sending reputation and your data stay with you.

[![Licence: AGPL-3.0](https://img.shields.io/badge/licence-AGPL--3.0-1f3fd9)](LICENSE)
![Self-hosted](https://img.shields.io/badge/self--hosted-Docker-0f1b3d)
![Next.js 16](https://img.shields.io/badge/Next.js-16-000000)
![Postgres 16](https://img.shields.io/badge/Postgres-16-336791)
![MCP server](https://img.shields.io/badge/AI%20agents-MCP-7c3aed)

[Quick start](#quick-start) · [Features](#features) · [Tour](#a-tour-in-pictures) · [Help](#help-your-first-hour) · [Guides](#guides) · [AI agents](#ai-agents-with-you-in-charge) · [Development](#development)

<br />

<img src="docs/screenshots/email-editor.png" alt="The drag-and-drop email editor" width="880" />

</div>

<br />

## Why Inboxmill

- **You own it.** One Docker Compose file on your own server. No per-contact pricing, no lock-in.
- **Your own senders.** Mail goes out through your SMTP server, Amazon SES, Postmark, Resend, Mailgun or SendGrid account. Texts go through your Twilio account.
- **A newsletter first.** Write, send and grow a list without a shop. Connect one when you sell online, and its orders and products drive segments, flows, revenue reports and predictions.
- **Safe with AI agents.** An agent can prepare everything. It can never send, post, reply or spend without your approval.
- **Careful sending.** Every email is tracked through its own state. Temporary failures are retried, and nothing is sent twice without you asking.

## Features

<table>
<tr>
<td width="50%" valign="top">

### Campaigns
Email, SMS and WhatsApp, made in three steps: setup, design, review and send. Drag-and-drop editor with columns, blog posts, countdowns, social links and rich text, and products when you connect a shop. Templates, brand colours, personal fields such as `{{first_name|there}}`, A/B tests of the subject line, topics people can choose, test sends, schedule, pause and resume.

</td>
<td width="50%" valign="top">

### Flows
Messages that send themselves: welcome, birthdays, a yearly check that people still want your emails, your own events, and with a shop order follow-up, win-back and abandoned cart. Steps for wait, email, SMS, WhatsApp, browser notification, conditions and yes/no branches.

</td>
</tr>
<tr>
<td valign="top">

### Social posts
Write once and post to eleven networks through Zernio. Calendar, inbox for comments and messages, post numbers, and paid boosts on Meta channels.

</td>
<td valign="top">

### Audience and segments
Contacts, tags, custom fields and CSV import. Filter on what people did and how often, orders, products and categories, country, consent, engagement and predictions, or describe who you want and let Janus fill in the filter. See how each segment grows and how customers move between groups. Send a saved filter to Meta or Google Ads as an audience, kept in step every night.

</td>
</tr>
<tr>
<td valign="top">

### Shop connection (optional)
WooCommerce, Shopify, Vendure, Medusa or Payload: products and orders, kept up to date. See what each contact bought and what each campaign earned. Customers review what they bought, you decide what is published, and your product pages and emails show it. They see their orders and wish list on a page of their own, without a password.

</td>
<td valign="top">

### Forms and site tracking
Popups, slide-ins, bars and embedded forms from one script tag, started from ready designs and shown to the visitors you choose. Prize wheels, scratch cards, gift boxes and product quizzes. Landing pages Inboxmill hosts for you, and products picked for each visitor on your own pages. Confirmation by email, and page and product views after the visitor agrees.

</td>
</tr>
<tr>
<td valign="top">

### Deliverability
Bounces and complaints from every API provider, a suppression list, one-click unsubscribe, and daily SPF, DKIM and DMARC checks of your sending domains.

</td>
<td valign="top">

### Reports and predictions
A page of cards you [arrange yourself](docs/reports.md): where sales come from, what sells and what is bought together, what a customer is worth, opens, clicks, texts and social numbers. Every table downloads as CSV, and the week can come by email. For each customer: the next likely order, the risk of losing them, and expected spend.

</td>
</tr>
</table>

## A tour in pictures

All captures are from the real app, taken during the automated browser tests with a made-up tea shop.

<table>
<tr>
<td width="50%"><img src="docs/screenshots/flow-editor.png" alt="A welcome flow with an email step and an SMS step" /></td>
<td width="50%"><img src="docs/screenshots/social-calendar.png" alt="The social calendar with a published and a scheduled post" /></td>
</tr>
<tr>
<td align="center"><b>Flows.</b> A welcome flow: an email, then an SMS for people who agreed to texts.</td>
<td align="center"><b>Social calendar.</b> What went out and what is planned, on every channel.</td>
</tr>
<tr>
<td><img src="docs/screenshots/social-inbox.png" alt="Answering a customer's Facebook message" /></td>
<td><img src="docs/screenshots/social-boost.png" alt="A boost waiting for the owner, with the most it can cost" /></td>
</tr>
<tr>
<td align="center"><b>Social inbox.</b> Answer comments and messages without leaving Inboxmill.</td>
<td align="center"><b>Boosts.</b> You see the most a boost can cost before a cent is spent.</td>
</tr>
<tr>
<td><img src="docs/screenshots/settings-request-review.png" alt="An agent's request to change the mail provider, waiting for approval" /></td>
<td><img src="docs/screenshots/janus-chat.png" alt="The Janus chat page" /></td>
</tr>
<tr>
<td align="center"><b>Approvals.</b> An agent asked to change the mail provider. Nothing changes until you say so.</td>
<td align="center"><b>Janus.</b> Ask your own assistant about your list and your messages, inside the app.</td>
</tr>
<tr>
<td><img src="docs/screenshots/form-editor.png" alt="The form editor with a live preview of a popup" /></td>
<td><img src="docs/screenshots/reports.png" alt="Reports: emails sent, opened and clicked, and sales from email" /></td>
</tr>
<tr>
<td align="center"><b>Forms.</b> Design a popup and try the real thing in the preview.</td>
<td align="center"><b>Reports.</b> What you sent, and what came of it.</td>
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

This starts the web app, the worker that does imports and sending, Postgres, and [Mailpit](https://mailpit.axllent.org), which catches email so you can try everything without sending real mail. In Settings, choose SMTP with server `mailpit` and port `1025`, and read the caught mail at http://localhost:8025.

<details>
<summary><b>Before you send to real people</b></summary>

<br />

- Put Inboxmill behind HTTPS and set `APP_URL` to that public address. Links in your emails point there.
- Keep `APP_SECRET` safe and unchanged. It encrypts your provider keys and signs every link.
- Back up the `postgres-data` volume, and the `media-data` volume that holds uploaded pictures and videos.
- Add your [sending domain](docs/mail-providers.md#sending-domains) and fix what the check reports.

</details>

<details>
<summary><b>One container instead of Compose (Coolify and similar hosts)</b></summary>

<br />

Build the `Dockerfile`, give the app a Postgres 16 database, and set four values: `DATABASE_URL`, `APP_URL`, `APP_SECRET`, and `WORKER_IN_APP=1`, which runs the worker inside the web app's container. The app listens on port 3000. Give `/data` permanent storage, or uploaded media is lost at the next deploy.

</details>

## Help: your first hour

Seven steps from an empty install to a first campaign. Each one links to its full guide.

1. **Connect a mail provider.** Settings → **Mail provider** → **Connect a provider**. Choose SMTP, Amazon SES, Postmark, Resend, Mailgun or SendGrid, enter the key and a from address, then press **Send a test email to me**. → [Mail providers](docs/mail-providers.md)
2. **Check your sending domain.** Settings → **Sending domains** → **Add a domain**. Fix what the SPF, DKIM and DMARC checks report, so your mail does not land in spam. → [Sending domains](docs/mail-providers.md#sending-domains)
3. **Bring in your contacts.** Audience → **Import CSV**. Upload a CSV of up to 20 MB and choose which column is which. Importing the same file again updates people instead of doubling them.
4. **If you sell online, connect your shop.** Skip this for a plain newsletter. Settings → **Shop** → **Connect a shop**, with a WooCommerce key, a Shopify app, or a Vendure, Medusa or Payload API key. Orders and products then show on each contact's page and in filters. → [Shop](docs/shop.md)
5. **Put a signup form on your site.** Forms → **New form**, then paste one script tag into your site's pages. No site? Make a landing page instead. → [Forms and tracking](docs/website.md)

   ```html
   <script async src="https://your-address/s.js"></script>
   ```

6. **Send a campaign.** Campaigns → **New campaign**, then three steps: **1 Setup** (subject and who gets it), **2 Design** (drag blocks into the email), **3 Review and send** (check everything, send yourself a test, then send now or pick a time).
7. **Let it run by itself.** Flows → **New flow** for a welcome series or an order follow-up. → [Flows](docs/flows.md)

<details>
<summary><b>Common questions</b></summary>

<br />

**No email arrives.** Check that the worker is running (`docker compose ps`): it does all the sending. Then press **Send a test email to me** in Settings; the provider's own error shows there.

**A campaign stopped by itself.** Inboxmill stops when the provider refuses you as a sender, or after many failures in a row, and says why on the campaign's page. Fix the provider, then press **Resume**. Nobody gets the email twice.

**An email shows "not confirmed".** The line to the provider broke after the email was handed over, so it may have gone out. Inboxmill never sends such an email again by itself.

**Links in emails point to localhost.** Set `APP_URL` to your public https address and restart.

**Texts go out late.** SMS, WhatsApp and browser notifications are held between 21:00 and 08:00 in your customers' time zone. → [Channels](docs/channels.md)

**People who bought are not in my audience.** Buying is not agreeing to marketing email. An order is joined to a contact once that person subscribes.

**I changed `APP_SECRET` and nothing works.** It encrypts saved keys and signs links. Put the old value back, or enter your provider keys again.

</details>

## Guides

| Guide | What it covers |
|---|---|
| [Reports](docs/reports.md) | Every card and how it counts, downloads, the weekly email |
| [Mail providers and sending domains](docs/mail-providers.md) | SMTP, Amazon SES, Postmark, Resend, Mailgun, SendGrid, bounce reports, DNS checks |
| [Connecting your shop](docs/shop.md) | WooCommerce, Shopify, Vendure, Medusa and Payload, what counts as an order, revenue per campaign, segments |
| [Campaigns](docs/campaigns.md) | The three steps, test sends, topics, A/B tests, SMS and WhatsApp campaigns, CSV export |
| [Flows](docs/flows.md) | Triggers, steps and branches, turning on and pausing |
| [SMS, WhatsApp and browser notifications](docs/channels.md) | Twilio, consent per channel, quiet hours, web push |
| [Product reviews](docs/reviews.md) | Asking for reviews, deciding on them, stars on your shop, reviews in emails |
| [Customer page and wish lists](docs/customer-page.md) | Orders and wish list without a password, the heart on your product pages, emails that follow |
| [Forms and tracking on your site](docs/website.md) | The script tag, forms, cookies and consent, reverse proxies |
| [Social posts](docs/social.md) | Zernio, channels, calendar, inbox, boosts |
| [Ad audiences](docs/ads.md) | Saved filters sent to Meta and Google Ads as hashed emails, kept in step nightly |
| [Predictions](docs/predictions.md) | How the numbers are worked out |
| [AI agents](docs/ai-agents.md) | The MCP server, access keys, what an agent can and cannot do |
| [REST API and webhooks](docs/api.md) | Endpoints, events about contacts, signed webhooks and retries |
| [Janus](docs/janus.md) | The assistant inside Inboxmill, and running it with Docker |

## AI agents, with you in charge

Inboxmill has a built-in [MCP](https://modelcontextprotocol.io) server with 60 tools, so an agent such as Claude Code can work in it the way you do in the screens.

```bash
claude mcp add --transport http inboxmill https://your-address/api/mcp --header "Authorization: Bearer <key>"
```

| An agent can | An agent cannot |
|---|---|
| Read contacts, campaigns, flows, reports and shop numbers | Send a campaign: you approve each send and its exact recipients |
| Write draft campaigns, filters, flows, forms and social posts | Turn on a flow or a form |
| Suggest answers to comments and messages | Post, answer or boost without your approval |
| Ask to change a connection | See any key or password, or delete anything |

Every call is recorded for 90 days, and a key can be revoked at once. See the [agents guide](docs/ai-agents.md).

## REST API and webhooks

The same keys work with a REST API at `/api/v1`, so your own systems can add contacts, record what people did and prepare campaigns, under the same rules as agents. Webhooks tell them when someone subscribes, unsubscribes or bounces, fills in a form, or a campaign finishes. Each delivery is signed and tried again for about two days.

```bash
curl -X POST https://your-address/api/v1/events -H "Authorization: Bearer <key>" -H "Content-Type: application/json" \
  -d '{"email": "ana@example.com", "name": "Started trial"}'
```

The endpoints are listed at `/api/v1/openapi.json`. See the [API guide](docs/api.md).

## Status

Inboxmill is at version 0.1 and under active development.

- **One owner account.** Team accounts are planned.
- **Not yet tried with real accounts:** social posting through Zernio, sending through Postmark, Resend, Mailgun and SendGrid, and the Shopify, Vendure, Medusa and Payload shops. They are tested against stand-in servers only.
- **Preview panels.** A few panels carry a **Preview** mark and show made-up data for an invented tea shop: the suggestions on Home and the predictions sample on Audience.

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

Make a file of test contacts:

```bash
pnpm exec tsx scripts/make-contacts-csv.ts 1000 > contacts.csv
```

### Tests

```bash
createdb inboxmill_test
pnpm test                               # unit and database tests
pnpm exec playwright install chromium   # once
pnpm e2e                                # full runs in a browser
```

The tests use the `inboxmill_test` database and empty it. Every outside service is replaced by a stand-in inside the test, so no real mail, text or post goes out.

### Built with

Next.js · React · Tailwind CSS · Postgres · Drizzle · pg-boss · Better Auth

## Licence

[AGPL-3.0](LICENSE). You can use, change and host Inboxmill freely. If you offer a changed version to others as a service, you must publish your changes under the same licence.
