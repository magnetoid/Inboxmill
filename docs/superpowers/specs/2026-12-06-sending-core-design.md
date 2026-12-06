# Inboxmill step 1: sending core

Date: 2026-12-06. Status: waiting for the owner's approval.

## Intent

Inboxmill is an open-source, self-hosted competitor to Klaviyo and Omnisend. Today it is a clickable dummy with fake data (commit `51d42a8`). Step 1 makes it do the one thing everything else depends on: **send a real email campaign to real contacts through the owner's own mail provider, and report what happened.**

The owner asked for "the best of both apps and more advanced features". That is several projects. The agreed order is: (1) sending core, (2) shop connection and real segments, (3) flows and more channels, (4) predictions and Copilot. This document covers step 1 only.

## Goals

After step 1, a person who runs `docker compose up` can:

1. **Sign in.** One owner account, created on first run. Email and password.
2. **Connect a mail provider.** Either any SMTP server or Amazon SES. Enter credentials, set the "from" name and address, send a test email to themselves.
3. **Bring in contacts.** Add one by hand, or import a CSV: upload, match columns to fields, see how many were added, updated and skipped (with reasons). Each contact has email, first name, last name, free-form extra fields, tags, and an email status: subscribed, unsubscribed, bounced, or complained.
4. **Pick who gets a campaign.** "Everyone subscribed", or a saved filter over tags and fields (for example: tag is `vip` and country is `IE`). The full segment builder comes with shop data in step 2.
5. **Write an email.** A simple block editor: heading, text, image (by URL), button, divider, spacer. Personal fields like `{{first_name}}` with a fallback. A live preview for desktop and phone. A second mode to paste ready-made HTML.
6. **Send it.** Now, or at a chosen date and time. Send a test to any address first.
7. **See what happened.** Per campaign: sent, delivered, opened, clicked, bounced, unsubscribed, failed, and which links were clicked. The Home and Campaigns screens show these real numbers.
8. **Trust the unsubscribe.** Every email has an unsubscribe link and the one-click unsubscribe header that Gmail and Yahoo require. Unsubscribing takes effect at once.

Screens that are not real yet (Flows, Forms, Reports, Copilot, and the sales and prediction parts of Home and Audience) stay in the app as they are, each with a visible "Preview" mark so nobody mistakes fake numbers for real ones.

## Non-goals (later steps)

SMS, push, WhatsApp. Shop sync, orders, sales attribution. Flows. Signup forms. A/B tests. Send-time optimisation. Predictions. Copilot. Drag-and-drop templates library. More than one user or workspace. Billing.

## Anti-goals (these make step 1 a failure even if it "works")

- An email goes to someone who is unsubscribed, bounced or complained.
- A contact gets the same campaign twice, or a crash mid-send silently drops recipients.
- Mail provider passwords or keys are stored readable in the database or end up in the repo.
- Fake numbers appear next to real ones without a "Preview" mark.
- Self-hosting needs more than Docker and one settings file.

## Constraints

- Builds on the existing Next.js 16 + Tailwind app and keeps its look (components in `components/ui.tsx`, colours in `app/globals.css`).
- Next.js 16 differs from older versions; the repo's `AGENTS.md` says to read the bundled docs in `node_modules/next/dist/docs/` before writing code.
- Must run on a small server (the owner hosts on a single box with Coolify). Target: 100,000 contacts and a 50,000-recipient campaign without trouble.
- Public repo: no secrets, no real personal data in code, tests or seed files.

## Approaches considered

**A. One Next.js app, Postgres, and a background worker that uses Postgres as its job queue. (Chosen.)**
The web app and the worker are the same codebase started in two modes. Jobs (send this email, run this import) live in Postgres. A self-hoster runs three containers: app, worker, database. Fewest moving parts, one language, and the job queue shares transactions with the data, which makes "never send twice" simpler to guarantee. Slower than a Redis queue at very high volume, which is far beyond the step 1 target.

**B. Same, with Redis and BullMQ as the queue.**
A faster and more common queue, but one more service for every self-hoster to run and back up, and the no-double-send guarantee has to span two stores. Worth revisiting if sending volume ever outgrows Postgres.

**C. Separate backend service (Python FastAPI) with Next.js only as the front end.**
Cleaner split, and Python is handy for the prediction work in step 4. But two codebases and two deploys from day one slow every feature down. A Python service can be added in step 4 for predictions alone.

The owner handed the technical choices over; A is the builder's pick for the reasons above.

## How it works (decided)

**Parts.** `app` (Next.js: screens, API, tracking endpoints), `worker` (same code, runs jobs), `postgres`. In development a fourth container, Mailpit, acts as a fake SMTP server so sending can be tested end to end without a real provider.

**Data.** Tables for: the owner account and sessions; contacts (with status and extra fields); tags; saved filters; provider settings (credentials encrypted with a key from the environment); campaigns and their content; one row per recipient per campaign (the "send" row: queued, sent, failed, bounced, complained, plus first-opened and first-clicked times); tracked links; raw events (open, click, unsubscribe, bounce, complaint).

**Sending a campaign.**
1. On "Send", the recipient list is frozen: one send row per subscribed contact matching the filter. A unique rule on (campaign, contact) makes duplicates impossible.
2. The worker takes send rows in small batches, renders the email for that contact, hands it to the provider, and marks the row sent or failed. Rate is limited by a per-provider "emails per second" setting. Temporary failures retry with growing delays, up to a limit; permanent failures are marked and not retried.
3. Contact status is checked again at the moment of sending, so an unsubscribe during a long send is respected.
4. A crash leaves rows as queued or in progress; on restart, in-progress rows that were never handed to the provider go back to queued, and rows whose hand-over may have happened become "unconfirmed" (see the builder's calls). A row marked sent is never sent again.
5. Scheduled campaigns are a job that fires at the chosen time and starts at step 1. A campaign can be cancelled while it is scheduled or paused while it is sending.

**Tracking.** Links are rewritten to pass through `/t/c/<token>`, which records the click and redirects. A tiny image at `/t/o/<token>` records opens. Tokens are signed so they cannot be guessed or altered, and redirects only go to links that were in the email. Tracking needs a public address for the app, set as `APP_URL`.

**Unsubscribe.** A signed link to a public page with one confirm button, plus the `List-Unsubscribe` and `List-Unsubscribe-Post` headers for one-click unsubscribe. Both set the contact to unsubscribed and record the event against the campaign.

**Bounces and complaints.** With SES, a webhook receives SES notifications (through Amazon SNS), verifies them, and marks the contact bounced or complained. With plain SMTP, only rejections at send time are caught; the settings screen says so plainly. "Delivered" is therefore "accepted by the provider, and not bounced since".

**CSV import.** Runs as a background job with progress. Email is required and validated. Existing contacts are updated, never duplicated. An import never re-subscribes someone who unsubscribed, bounced or complained. The person importing must tick a box confirming these contacts agreed to receive email.

**Screens.** Campaigns, Audience, Settings and the email parts of Home become real. New: sign-in, first-run setup, campaign editor, campaign report, CSV import, public unsubscribe page.

## Builder's calls (not decided by the owner; change freely)

- Database access with Drizzle; job queue with pg-boss; sign-in with Better Auth; email HTML rendered with React Email; tests with Vitest plus Playwright for one full "import, write, send, open, click, unsubscribe" run against Mailpit.
- Block editor is built in-house and kept small rather than adopting a large third-party editor.
- Open tracking counts an open once per recipient; no attempt to filter Apple Mail's automatic opens in step 1 (noted on the report).
- Licence: AGPL-3.0, the usual choice for open-source apps that compete with hosted services. **The owner should confirm this; it is hard to change later.**

Added after a builder's read of this document:

- **When a send's outcome is unknown, never risk a duplicate.** If the worker dies after handing an email to the provider but before recording it, nobody can tell whether it went out. Such rows are not re-sent automatically. They move to an "unconfirmed" state, the campaign report shows the count, and the owner can re-send to them with one button. Rows that were only picked up and never handed over go back to queued as described above. The kill test therefore asserts: nobody is emailed twice, and every recipient is either sent or listed as unconfirmed.
- **SES setup is done by hand, with a guide.** The app talks to SES through its API (not SES SMTP). The owner creates the Amazon notification topic themselves and pastes Inboxmill's webhook address into it; the settings screen gives step-by-step instructions and shows whether notifications are arriving. The app does not create Amazon resources.
- **Suppression outlives deletion.** Contacts can be deleted. Unsubscribes, bounces and complaints are also kept in a separate list keyed by email address, so deleting and re-importing someone never makes them mailable again. The owner can manually set an unsubscribed or bounced contact back to subscribed, after a confirmation that the person asked for it. A contact who complained can never be re-subscribed from the app.
- **Saved filters:** groups joined by "all of" or "any of"; conditions are: field equals, does not equal, contains, is set, is not set; has tag, does not have tag. Number and date comparisons come in step 2. The stored format must be one step 2's segment builder can extend rather than replace.
- **Settings screen:** SMTP and SES become real. The "Sending domains" checks (SPF, DKIM, DMARC) and every other connection stay as they are with a "Preview" mark; real DNS checking is not part of step 1.

## Left to the builder

Exact table columns and indexes, library versions, file layout, batch sizes and retry timings, the look of the new screens within the existing style, and wording of error messages.

## Done means

On a fresh machine: `docker compose up`, create the owner account, connect Mailpit as SMTP, import a CSV of 1,000 made-up contacts, write a campaign in the block editor, send it, and see 1,000 emails in Mailpit; opening one and clicking its link shows up in the campaign report; clicking unsubscribe changes that contact's status, and a second campaign skips them. Killing the worker mid-send and restarting it ends with nobody emailed twice and every recipient either sent or listed as unconfirmed. Automated tests cover these.
