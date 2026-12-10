# Closing the gap with Klaviyo and Omnisend: P16 to P19

Four phases, each its own pull request on top of the one before. P14 (translations) comes after them.

Left out on purpose: product reviews, loyalty links, mobile app push, a customer-service agent, a two-way SMS inbox,
a library of ready-made integrations, and comparisons with similar shops (one self-hosted app has no other shops' numbers).

Rules that hold throughout: agents prepare, the owner starts; migrations only add; nothing new is sent to anyone
whose consent does not cover it.

## P16 Shop-smart emails

**One block, `products`.** `source` says what it shows, worked out for each person at the moment of sending:

| source | shows |
|---|---|
| `cart` | what the person left in their cart: added in the last 7 days, not taken out, not ordered since |
| `subject` | the product a flow is about (back in stock, price drop) |
| `for_you` | bought together with what they bought, viewed or carted; filled up with best sellers |
| `viewed` | what they looked at in the last 30 days, newest first |
| `best_sellers` | most ordered in the last 90 days |
| `newest` | newest in the shop |

`max` 1 to 9, `perRow` 1 to 3, `label` for the button. Never shown: hidden products, products without a page, products
known to be sold out, and, for everything except `cart`, `subject` and `viewed`, what the person already bought.
Nothing to show: the block is left out. Previews and tests show real products from the shop.

**Show only to.** Any block can carry `showTo: { name, filter }`, a copy of a saved filter. People outside it do not get the block.
The copy keeps an approved email as it was approved, whatever happens to the saved filter later.

**How it is sent.** An email with neither is rendered once, as before. Otherwise the blocks are resolved for each person,
then rendered (equal results are rendered once). Links of products found this way are added to the campaign's links, so clicks count.

**Merge tags** `{{product}}` and `{{product_url}}`: the flow's product, or the first item in the cart. In emails and in text steps.

**Back in stock.** `products.in_stock` (null: the shop does not say) and `restocked_at`. A new form kind, `stock`, is placed on the
product page and shows itself only when the page says the product is sold out (JSON-LD `OutOfStock`, or `data-sold-out`).
It is a signup like any other, with its consent words and confirmation, plus a row in `stock_alerts`.
The trigger `back_in_stock` brings in each person once per request, when the product came back after they asked.
WooCommerce and Shopify only: Vendure and Medusa do not report a stock change as a product change.

**Price drop.** `products.price_before_cents` and `price_dropped_at`. The trigger `price_drop { percent }` brings in subscribed people
who looked at the product in the 30 days before and have not bought it since.

**Carts.** The script also reports what is taken out (`remove_from_cart`). A cart or browse run ends as soon as the person orders.

**Phone in forms.** `askPhone` with the owner's own consent words, and which channels they cover. The number is optional for the visitor.
It is stored only for a new contact, or when the browser already belongs to that contact: a stranger who knows an address cannot change it.

**Recommendation data.** `product_pairs`: for each product the 20 bought most by the same people, counted once a night from a year of orders.

## P17 Better sending

- **Message limit:** a setting, "not more than one campaign email in N hours". Campaigns skip people who had any email within it, and say so in
  the report. Flow emails always go and count towards the limit. A campaign can opt out.
- **When each person gets it:** at once, at a set hour in their own time zone, or at the hour they usually open. The time zone comes from the
  site script and signup forms. Unknown: the owner's time zone.
- **Send again to people who did not open:** a new draft with another subject, whose audience is fixed to them.
- **A/B tests** of the whole email, not only the subject; a random split step in flows.
- **Warm-up** for a new sending domain: a daily ceiling that grows over four weeks. What does not fit waits for the next day.

## P18 Forms and audience

- Steps in a form (email first, then name and phone), a prize wheel with prizes and odds set by the owner and drawn on the server,
  and A/B tests of two versions of a form.
- Customer groups from recency, frequency and money: champions, loyal, promising, new, at risk, lost. A filter condition and a panel in Audience.

## P19 Reports

- Click map on the sent email, monthly repeat-purchase cohorts, a funnel from sent to ordered.
- Holdout: a share of people who get nothing from a campaign or flow, and the difference in what they spent.
