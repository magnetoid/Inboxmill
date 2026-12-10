# P11: real panels

## Goal

No example numbers anywhere in the app. Home's "Shop sales and automation" section and the Predictions panel on Audience show the owner's own data. `lib/data.ts`, `home-preview.tsx` and the "Preview" mark are deleted.

## What each panel shows

Period: 7, 30 or 90 days, chosen with links (`/?days=7`), 30 by default. Days are UTC, like the rest of Home. "Earned" money means paid orders (`COUNTED`) in the shop's currency that were credited to an email: the buyer clicked in it at most 5 days before ordering (`orders.campaign_id`). Flow emails are campaigns with a `flow_id`, so the money splits into flows and campaigns.

- **Four figures** (shop connected): earned from Inboxmill, orders from emails, earned per email sent, and subscribers. Each has a small trend line and the change against the period before. Subscribers: the number now, with how many joined (contacts added in the period that are not pending) and left (suppressions added in the period). The change compares with now − joined + left.
- **Sales chart** (shop connected): the whole shop and the part credited to Inboxmill, per day.
- **Where the sales came from** (shop connected): flows and campaigns, with each one's money, share and earnings per email sent.
- **Top flows**: up to 5 flows that sent email or earned in the period. Each shows emails sent, the share clicked and sales (a dash with no shop).
- **Worth doing next**: up to 3 suggestions worked out from the data by fixed rules, not by an AI, and with no invented money figures:
  - no live flow that starts on subscribe → turn on a welcome email;
  - a shop is connected and there's no live cart flow → remind people about their cart;
  - there are customers who are probably lost and no live "has not ordered" flow → win them back;
  - there are sleepers → stop writing to them.
  The panel is hidden when no rule applies.
- **Audience growth**: joined and left per week, for the last 12 weeks.
- **Sending health** (shown once something was sent in the period): delivered, bounced and marked as spam, as shares of sent. A ring shows the delivered share. Warnings:
  - bounces above 2%;
  - spam reports above 0.1%;
  - sleepers: subscribed contacts who got at least 3 emails in the last 120 days and opened or clicked none.
  Nothing claims "landed in the inbox", because Inboxmill can't know that.
- **Coming up**: up to 6 scheduled campaigns and scheduled social posts in the next 14 days, soonest first. Empty state: "Nothing is scheduled".

With no shop connected, the four sales panels are replaced by one line linking to Settings.

## Audience: Predictions

Shows up to 5 contacts with the highest expected spend: name, expected spend, risk (Ordering as usual / Later than usual / Probably lost) and expected next order date. The panel is hidden when there are no predictions.

## Code

- `lib/home.ts`: `homeSales(days)`, `topFlows(days)`, `growth(weeks)`, `sendingHealth(days)`, `comingUp()`, `suggestions()`.
- `lib/predictions/compute.ts`: `topPredictions(limit)`.
- `lib/money.ts`: `money(cents, currency)` with no database import, so browser code can use it. `lib/shop/stats.ts` re-exports it.
- `components/dashboard-charts.tsx`: `RevenueChart` takes cents and a currency.
- Delete `lib/data.ts`, `app/(app)/home-preview.tsx`, `components/preview-mark.tsx`, `PreviewMark` and the `preview` props on `Panel` and `PageHeader`.

No schema change.

## Tests

`tests/home.test.ts` against the real database, covering:
- the period windows and the earlier period;
- the flow and campaign split;
- currency and paid-status filters;
- joined and left;
- the health rates and sleepers;
- the coming-up window;
- each suggestion rule switching on and off;
- `topPredictions` order.

E2E: Home shows no "Preview" mark and no "Example numbers".
