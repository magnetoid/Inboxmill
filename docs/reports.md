# Reports

**Reports** is a page of cards. **Arrange** chooses which ones you see and in what order. The choice is yours alone: everyone in
the team has their own page. A card with nothing to show yet stays hidden. At the top you choose 30 or 90 days.

Days are UTC and count today. Sales are orders your shop says are paid, in the shop's currency. Refunded orders are left out.

## Cards about sales

- **Where sales come from**: everything the shop sold, split into campaigns, flows and the rest, and into first orders and
  returning customers. An order belongs to the email the buyer clicked in during the days before (5, or what you chose in Settings).
  Clicks in SMS and WhatsApp messages are not measured, so what they sell is under "Not from an email".
- **Sales by flow** and **Sales by form**: what each one brought. For a form that is every order, in the period, by people who signed up
  through it, after they did.
- **What sells**: pieces, orders and sales of each product. "Bought again" is the share of a year's buyers who have the product in two
  orders or more. A "–" under Sales means the shop did not say what each line cost; Inboxmill does not guess from today's price.
- **Bought by the same people**: pairs of products, counted each night from a year of orders.
- **What a first purchase leads to**: what people spent in the 90 days from their first order, by the products in that order. Only people
  who have had all 90 days, so early customers do not win by having had more time, and products at least three people began with.
- **What a customer is worth**: the average so far, and by quarter what new customers spent within 30, 90, 180 and 365 days of their first
  order. A "–" means not everyone of that quarter has been a customer that long.
- **Do new customers come back?** and **Customers at risk**: see [Predictions](predictions.md).

A person is an email address. Orders without one count as sales, not as people.

## Downloads

The arrow in a card's corner downloads its table as CSV. The files hold totals only, no addresses, so everyone who sees Reports may
download them.

## The weekly email

**Weekly email** (owner and admins) sends last week's sales, emails and subscribers, next to the week before, to the team members you choose.
It comes on Monday after 8:00 in your workspace's time zone, in the language each person uses the app in. A week in which nothing happened
sends nothing. **Send me last week's now** sends it to you at once.

## For agents and the API

`get_sales_report`, `get_product_report` and `get_customer_value` read the same numbers, for up to 365 days.
See [AI agents](ai-agents.md) and the [API](api.md).
