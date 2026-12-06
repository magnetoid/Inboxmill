# Website snippet implementation plan

**Goal:** One script tag that shows Inboxmill signup forms on a shop's site and records visitor activity.
**Architecture:** Public route handlers under `app/s.js`, `app/api/site/*`, `app/c/[token]`; logic in `lib/site/*`; the script is a plain-JS string built in `lib/site/script.ts`.
**Spec:** `docs/superpowers/specs/2026-12-06-website-snippet-design.md`

## Global constraints

- Public repo: `@example.com` in tests, no secrets.
- Settings are edited in modal dialogs.
- Read `node_modules/next/dist/docs/` before using an unfamiliar Next API.
- Public endpoints answer the same for known and unknown addresses.

## Review focus

1. A stranger submits someone else's address: with confirm on, no campaign reaches them unless they click; with confirm off, an unsubscribed, bounced or complained address stays as it is.
2. Flooding: events and signups beyond the limits are refused; oversized bodies are refused.
3. The signup answer and timing do not reveal whether an address is a contact.
4. The confirm token works once for its purpose only and cannot be used as an unsubscribe or tracking token.
5. Script safety: form text set by the owner cannot run as HTML on the shop's page; the `_im` token cannot attach a visitor to someone else's contact without the signed token.

## Tasks

1. **Data and rules** — schema + migration (`forms`, `visitors`, `site_events`, status `pending`); `lib/site/forms.ts` (CRUD, `setFormStatus` refusing live+confirm without a provider), `lib/site/subscribe.ts` (`subscribe({formId, email, firstName, visitorId})`, `confirm(token)`), `lib/site/events.ts` (`recordEvent`, `identify`, `formStats`, `contactActivity`, `pruneSiteEvents`). Tests: `tests/site-subscribe.test.ts`, `tests/site-events.test.ts`.
2. **Public endpoints** — `app/api/site/forms`, `events`, `subscribe`, `app/c/[token]`, `app/s.js`, proxy paths, IP limits, CORS. Tests: `tests/site-api.test.ts`.
3. **The script** — `lib/site/script.ts`. Test: script text parses; behaviour is covered by Task 5's browser test.
4. **Screens** — Forms list, editor with preview, install dialog, contact activity, `pending` badge, email-click identify (`_im`). Tests for `_im` in `tests/site-events.test.ts`.
5. **Browser test and README.**
