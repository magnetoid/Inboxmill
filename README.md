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
- **Website forms**: popups, slide-ins, bars and embedded signup boxes, designed in Inboxmill and shown on your shop by one script. Optional confirmation by email.
- **Visitor tracking**: pages and products a visitor looks at, joined to the contact once they sign up or click through from an email.
- **Shop connection (WooCommerce)**: products and orders are copied from your shop and kept up to date. Each contact's page shows what they bought, and campaign reports show what a campaign earned.
- **Segments**: saved filters can ask about orders, money spent, products bought, visits to your site, email activity and when someone was added.
- **AI agents (MCP server)**: an agent with an access key can read your audience and reports and prepare campaigns. It can never send: you approve each send.

## What is a preview

Screens and panels with a **Preview** mark show made-up data for an invented tea shop. They show where Inboxmill is going and do nothing yet: Flows, Reports, Copilot, SMS, push, WhatsApp, sending domains and connections other than WooCommerce.

Next on the list: flows and more channels, then predictions and Copilot.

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

## Connecting your shop

Settings → **Shop** → **Connect a shop**. Today this works with WooCommerce.

1. In your shop, open WooCommerce → Settings → Advanced → REST API and add a key with **Read/Write** access. Inboxmill only reads products and orders. It needs write access once, to ask the shop to report new orders.
2. Enter your shop's address (it must start with `https://`), the consumer key and the consumer secret. The secret is stored encrypted and never shown again.

Inboxmill then copies your products and orders. After that the shop reports new and changed orders itself, and Inboxmill checks every 15 minutes for anything it missed. If your shop cannot reach Inboxmill (for example while you try it on your own computer), the 15-minute check does all the work.

What you should know:

- **People who buy are not added as contacts.** Buying is not agreeing to marketing email. An order is joined to a contact when someone with the same address subscribed, before or after the order.
- **An order counts** when the shop marks it as processing or completed. Refunded, cancelled and unpaid orders are listed on the contact's page but left out of sums and filters.
- **What a campaign earned** is the total of orders placed within 5 days after that person clicked a link in it.
- Sums use your shop's currency. Orders in another currency are stored but not added up.
- **Disconnect** forgets the keys. Orders and products already copied stay.

**Segments.** A saved filter is a segment. Under Audience → **New filter** you can combine tags and fields with: number of orders, money spent, bought (or did not buy) a product, visited the site, viewed a product, opened or clicked an email, and added in the last days. Most take "in the last N days". Use a saved filter as a campaign's audience.

## Forms and tracking on your shop's site

Forms → **Add to your site** gives you one script tag. Paste it into every page of your shop, just before the closing `body` tag:

```html
<script async src="https://your-address/s.js"></script>
```

**Forms.** Make a form under Forms, choose when it shows (after some seconds, after scrolling, or when the visitor is about to leave), and press **Go live**. It appears on the site without touching the site again. An embedded form sits where you paste its `<div data-inboxmill-form="…"></div>` tag.

**Your shop's address.** In the same dialog, add the address of each site that carries the script (for example `shop.example.com`). Inboxmill records activity only from these sites, and links in your emails tell only these sites who clicked. Forms show on any site that has the script.

**Confirm by email** is on for new forms: a new person gets one email with a button and is subscribed only after pressing it. Switch it off per form to subscribe people at once. Someone who unsubscribed can only come back by confirming from their own inbox; bounced addresses and people who reported spam are never changed. The confirmation email is sent by the worker a few seconds after the signup. One address gets at most three of them, the link works for seven days, and people who never confirm are removed after 30 days.

**Tracking and cookies.** Forms show straight away. Recording what a visitor looks at uses a first-party cookie (`im_v`, one year), so it starts only when your cookie banner tells Inboxmill the visitor agreed:

```html
<script>
  window.inboxmill = window.inboxmill || [];
  window.inboxmill.push(["consent", true]);
</script>
```

If your shop needs no consent for this, add `data-consent="granted"` to the script tag and recording starts at once.

What is recorded: page views (address without the part after `?`, and the page title) and product views. A product is read from the page's schema.org `Product` data, which most shop systems add by themselves, or you can send it: `inboxmill.push(["product", { id: "sku-1", name: "Sencha", price: 12.5 }])`. On a site that changes pages without reloading, call `inboxmill.push(["page"])` after each change. Activity is kept for 180 days and shows on each contact's page.

A visitor becomes a known contact when they sign up through a form, or when they click a link in one of your emails that leads to one of your sites.

**Behind a reverse proxy.** The public endpoints limit requests per visitor address, read from the last entry of `X-Forwarded-For`. If two or more proxies sit in front of Inboxmill, set `SITE_PROXY_HOPS` to that number.

## Let an AI agent work in Inboxmill

Inboxmill has a built-in [MCP](https://modelcontextprotocol.io) server, so an AI agent such as Claude Code can work in it the way you do in the screens.

**What an agent can do**

- Read: contacts, tags, saved filters, campaigns, previews and reports, and from a connected shop its numbers, products and orders (never the shop's keys, and never the address of a buyer who is not a contact).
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
pnpm e2e                                # full run in a browser: set up, import, send, track, unsubscribe, agent approval, website popup, shop
```

The tests use the `inboxmill_test` database and empty it. They send mail only to a fake SMTP server inside the test.

## Built with

Next.js, React, Tailwind CSS, Postgres, Drizzle, pg-boss, Better Auth.

## Licence

[AGPL-3.0](LICENSE). You can use, change and host Inboxmill freely. If you offer a changed version to others as a service, you must publish your changes under the same licence.
