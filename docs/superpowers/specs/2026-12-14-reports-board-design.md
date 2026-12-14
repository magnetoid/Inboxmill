# A10: reports you arrange, products, customer value, a weekly email

Reports becomes a board of cards. Each person chooses which cards they see and in what order. New cards say where sales come
from, what sells, what is bought together, which first purchase brings people back, and what a customer is worth over time.
Every table can be downloaded, and the week's numbers can come by email. No new tables: choices are rows in `settings`.

## What counts

- A sale is an order the shop says is paid (`COUNTED`) in the shop's currency. Refunded orders are out, as everywhere else.
- Days are UTC and the period is whole days with today, the same as Home, so the two pages agree.
- A person is an email address. Orders without one count as sales, never as people.
- What an email earned is what it was credited with when the order came in (`lib/shop/link.ts`). Texts have no measured clicks
  yet (A8), so nothing is credited to them, and the page says so.

## Cards (`lib/reports/cards.ts`)

| id | shows | on at first | needs a shop |
| --- | --- | --- | --- |
| `sales` | all sales, split into campaigns, flows and the rest; new and returning customers | yes | says how to connect one |
| `email`, `funnel`, `best`, `growth`, `delivery`, `texts`, `cohorts`, `risk`, `social` | as before | yes | `cohorts`, `risk` |
| `flows` | each flow: sent, clicked, orders, sales | yes | no |
| `products` | each product sold: pieces, orders, sales, how many buyers bought it again within a year | yes | yes |
| `value` | what customers spent within 30, 90, 180 and 365 days of their first order, by quarter | yes | yes |
| `forms` | each form: signups, and what those people ordered since | no | no |
| `together` | pairs of products bought by the same people (`product_pairs`, counted nightly) | no | yes |
| `first` | what people bought first, and what they spent in the 90 days from then | no | yes |

`report_board:<user id>` = `{cards: [...]}`. Anyone who may see reports may arrange their own. Unknown ids are dropped; an
empty choice is refused. Only the chosen cards are read from the database, each on its own, so one slow card holds up no other.

## Fair numbers

- **Value**: a window is shown only when every person of that quarter has had the whole of it. Otherwise "–", not a low number.
- **First purchase**: only people whose first order is at least 90 days old, and only what they spent in those 90 days, so early
  customers do not win by having had more time. Under 3 people a product is left out.
- **Bought again**: of the buyers in the last 365 days, those who have the product in two orders or more.
- **Sales of a product**: "–" when the shop does not say what each line cost. Never worked out from today's price.

## Downloads

`GET /api/export/reports/<card>?days=30`, for anyone signed in with `view`: these are totals, without a single address.
CSV with plain headers, amounts as `12.50`, a `currency` column. Same cell rules as the contact export (no formulas).

## The weekly email

- Off at first. Reports → "Weekly email" (`manage`): which team members get it. `weekly_report` = `{members: [...]}`.
- Monday from 08:00 to 20:00 in the workspace's time zone, about the Monday to Sunday just gone, next to the week before.
- Says: sales and the part from Inboxmill, orders, emails sent, opened and clicked, joined and left, the best email, and what is wrong with delivery.
  In the language the reader chose for the app. A link to Reports.
- A week in which nothing happened, after another such week, sends nothing.
- Once only: `weekly_report:<week>:<member>` is written before the email goes, so a crash cannot send twice. When the mail
  service refuses for a passing reason the row goes away and the next quarter of an hour tries again.
- "Send me last week's now" sends it to the person who clicks.
- It goes to the team, not to customers: no unsubscribe link, but a line on where to turn it off.

## Agents and the API

`get_sales_report`, `get_product_report`, `get_customer_value`: reading only, up to 365 days. The weekly email is the owner's to turn on.
