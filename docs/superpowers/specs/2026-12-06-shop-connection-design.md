# Shop connection and segments: design

Date: 2026-12-06. Status: built on the builder's own calls. The owner has not approved this design or chosen the first shop system; a standing instruction said to keep building. Every call is marked "builder's call".

## Why

Step 2 of the build order. Inboxmill knows who subscribed and what they read. It does not know what they bought. With orders and products it can answer "who bought twice", "who spent over 100", "what did this campaign earn", and later steps (flows, predictions) need the same data.

## Goals

1. The owner connects one WooCommerce shop in Settings.
2. Products and orders are copied into Inboxmill and kept up to date.
3. Orders are joined to contacts by email address.
4. Saved filters can ask about orders, spending, products bought, visits to the site and email activity. These are the segments.
5. The owner sees orders on a contact's page, and what each campaign earned.
6. Agents (MCP) can read shop numbers and products and use the new conditions.

## Non-goals

- Shopify and other shop systems. The code keeps the shop-specific part in one file so another can be added.
- More than one shop.
- Writing anything to the shop (coupons, customers).
- Carts and checkouts that were started and left. That belongs to flows (step 3).
- Adding shop customers as contacts.

## Anti-goals

- Emailing a customer who never agreed to marketing because they bought something.
- Storing the shop's secret key readable, or showing it again after saving.
- An unsigned or wrongly signed webhook changing data.

## Builder's calls

- **WooCommerce first.** Inboxmill is self-hosted and open source; so is WooCommerce, and its REST API needs only a key pair the owner creates in their own shop.
- **Customers are not imported as contacts.** WooCommerce has no "agreed to marketing" mark. Orders are stored with their email address and joined to a contact when one with that address exists, now or later.
- **An order counts** when its status is processing or completed. Refunded, cancelled, failed and unpaid orders are stored but do not count in numbers or conditions.
- **A campaign earned an order** when the order was placed within 5 days after that contact clicked a link in it. The latest such click wins.
- **Keeping up to date:** webhooks for new and changed orders and products, plus a full check every 15 minutes for whatever a webhook missed. If the shop cannot reach Inboxmill (a local address), the 15-minute check alone does the work.
- **HTTPS is required** for the shop address, except localhost for development.
- **Disconnecting** removes the keys and stops updates. Orders and products already copied stay.
- **Saved filters keep their name.** No rename to "segments" in screens or tools; the README says they are the segments.
- Money is shown in the shop's own currency. Orders in another currency are stored but left out of sums.

## How it works

### Connecting
Settings gets a real **Shop** panel. "Connect a shop" opens a dialog: shop address, consumer key, consumer secret (the owner makes a read/write key in WooCommerce → Settings → Advanced → REST API; write is needed only so Inboxmill can register its webhooks). On save Inboxmill reads one product and the currency to prove the keys work, stores the secret encrypted, registers four webhooks (order created, order updated, product created, product updated) with a random secret, and starts the first copy.

### Copying
A worker job pages through products, then orders, oldest change first, 100 at a time, remembering how far it got. It stops after 20 pages and queues itself again, so one job never runs long. Every 15 minutes the worker queues it again from the remembered point.

### Webhooks
`POST /api/webhooks/shop`. The body's HMAC-SHA256 (base64, header `X-WC-Webhook-Signature`) must match the stored secret. Bodies over 1 MB are refused. A valid order or product is stored the same way the copy job stores it.

### New filter conditions
- orders: at least / at most / exactly N, ever or in the last D days
- spent: at least / at most an amount, ever or in the last D days
- bought / did not buy a product, ever or in the last D days
- visited / did not visit the site in the last D days
- viewed / did not view a product whose name contains a text, in the last D days
- opened / clicked / did neither, in the last D days
- added in the last D days / longer ago

### Screens
- Settings → Shop panel: state, last update, product and order counts, "Update now", "Disconnect".
- Contact page: orders with date, number, state and total; number of orders and total spent.
- Campaign report and Home: orders and revenue the campaigns earned; Home also shows the shop's last 30 days.
- Filter builder: the new condition kinds.

### MCP
Read tools `get_shop_overview`, `list_products`, `list_orders`. `get_contact` adds order count and total spent. The filter help text lists the new conditions.

## Data
- `shops`: kind, url, consumer key, encrypted secret (the webhook secret is made from the app secret and the address, not stored), currency, last update, last error, how far the copy got.
- `products`: shop's id, name, sku, price, address, picture, state.
- `orders`: shop's id, number, email, contact, state, total, currency, when placed, items (product id, name, quantity, total), campaign that earned it.

## Testing
Unit and database tests against a small fake WooCommerce server: connect with good and bad keys, paging and resuming, orders joined to contacts now and later, counting rules, webhook signature, each new condition, attribution. The browser run gets a leg: connect the fake shop, see orders on a contact, build a filter "ordered at least once".
