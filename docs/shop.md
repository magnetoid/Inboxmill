# Connecting your shop

<img src="screenshots/settings-shop.png" alt="The shop panel in Settings" width="820" />

Settings → **Shop** → **Connect a shop**, then choose what your shop runs on. Secrets are stored encrypted and never shown again.

| Shop | What you paste | Where you find it | New orders arrive |
| --- | --- | --- | --- |
| **WooCommerce** | Shop address (`https://…`), consumer key, consumer secret | WooCommerce → Settings → Advanced → REST API → add a key with **Read/Write** access. Inboxmill only reads; it needs write access once, to ask the shop to report new orders. | At once |
| **Shopify** | Address ending in `.myshopify.com`, client ID, client secret | In Shopify's [Dev Dashboard](https://dev.shopify.com/dashboard/), in your store's organisation, create an app with the access scopes `read_products`, `read_orders` and (for orders older than 60 days) `read_all_orders`. Release it and install it on your store. The client ID and secret are in the app's settings. | At once |
| **Vendure** | Admin API address, API key, your shop's website (optional) | Vendure 3.6 or newer, with `'api-key'` in `authOptions.tokenMethod`. Dashboard → Settings → API Keys, with a role that may read the catalog and orders. | Within 15 minutes |
| **Medusa** (v2) | Medusa server address, secret API key, your shop's website (optional) | Medusa admin → Settings → Secret API Keys. | Within 15 minutes |
| **Payload** (CMS 3 with its [ecommerce plugin](https://payloadcms.com/docs/ecommerce/overview)) | Website address, API key, the collection the key belongs to (`users` if left empty) | Turn on `auth: { useAPIKey: true }` for your users collection, then open an admin user in Payload's admin panel, tick **Enable API Key** and save. It must be an admin: anyone else may read only their own orders. | Within 15 minutes |

Inboxmill then copies your products and orders, and checks every 15 minutes for anything new or changed. WooCommerce and Shopify also report changes themselves. If your shop cannot reach Inboxmill (for example while you try it on your own computer), the 15-minute check does all the work. Vendure and Medusa products link to your shop's website followed by `/products/` and the product's handle, so give that address if you want product blocks in emails to link anywhere.

**A shop on your own network.** Inboxmill calls only public addresses. A shop whose name leads to a private one (such as `10.x`, `172.16.x`, `192.168.x` or `localhost`) is refused. A shop on the same server that is reached by its public domain works without any setting. If yours can be reached only by a private address, set `WEBHOOK_ALLOW_PRIVATE=1` in Inboxmill's `.env` and restart it. The setting covers the whole install: every admin of every workspace can then point a shop, webhook or blog at addresses inside your network. The shop's address must still start with `https://`.

Each shop's order states are read the same way: an order is **paid for** when Shopify says paid (or partly refunded), Vendure says its payment is settled, shipped or delivered, Medusa says its payment was captured, or Payload says processing or completed. Open carts are not orders. Vendure, Medusa and Payload do not tell Inboxmill when a product is deleted, so a deleted product stays listed until you disconnect.

**Payload** stores less than the other shops, so a few things work differently:

- Inboxmill uses the plugin's usual names: the collections `products`, `orders` and `transactions`, the API under `/api`, and `title`, `slug`, `gallery`, `meta.image` and `categories` of a product, as in Payload's ecommerce template. Fields your website does not have are left out.
- Product links go to the website address followed by `/products/` and the slug. If your shop's pages are elsewhere, give that address too.
- An order says what was paid in total, not for each line. The price of a line shows only when it is certain.
- Money is counted in the currency of your latest order.
- A new price or stock of a variant arrives when the product itself is saved.

What you should know:

- **People who buy are not added as contacts.** Buying is not agreeing to marketing email. An order is joined to a contact when someone with the same address subscribed, before or after the order. The one exception: while a flow marked [About an order](flows.md#messages-about-an-order) is on, the buyer of a new order is kept as "Customer, not subscribed" and gets messages about their orders only.
- **An order counts** when the shop marks it as processing or completed. Refunded, cancelled and unpaid orders are listed on the contact's page but left out of sums and filters.
- **What a campaign earned** is the total of orders placed within 5 days after that person clicked a link in it.
- Sums use your shop's currency. Orders in another currency are stored but not added up.
- **Disconnect** forgets the keys. Orders and products already copied stay.

## Orders on their way

Flows can start when an order is sent, delivered, refunded or cancelled. Shops report this differently:

| Shop | Sent | Delivered | Tracking link |
| --- | --- | --- | --- |
| **WooCommerce** | The order is **Completed**, or a shipping plugin's "Shipped" state | A plugin's "Delivered" state | From the Shipment Tracking plugin |
| **Shopify** | Fulfilled or partly fulfilled | When the delivery company tells Shopify, for every parcel | Yes |
| **Vendure** | Shipped or partly shipped | Delivered | Number only |
| **Medusa** | Shipped | Delivered | Yes, when the shipment has a label |
| **Payload** | The order is **Completed** | No | No |

Orders Inboxmill already knew before this was added start nothing for what happened earlier.

## Segments

A saved filter is a segment. Under Audience → **New filter** you combine conditions about:

- **The person:** fields, tags, when they were added, which channels they agreed to, the form they signed up through, and whether they are in another saved filter.
- **Orders:** how many, money spent, average order, a product, a category, and the country or city of the latest order.
- **What they did:** "Did something" counts orders, emails, visits, carts, checkouts, forms and your own events, with up to three details, for example "viewed a product at least 3 times in the last 14 days, where price is at least 50". There is also an engagement score from 0 to 100.
- **What is worked out each night:** customer groups, moves between them, and [predictions](predictions.md).

Groups can be nested, each matching all or any of its conditions. Most conditions take "in the last N days"; site activity and your own events are kept for 180 days.

**From a sentence.** With [Janus](janus.md) connected, describe who you want and it fills in the conditions. Nothing is saved until you save it.

**Growth.** The list shows how each filter changed in 30 days, and opening one shows up to 180 days. Sizes are noted once a night and start again when you change the conditions.

**A filter inside another** follows it as it changes. Inboxmill does not let you delete a filter that something still uses.

Countries, cities and categories come from your shop. After updating to this version the shop is read again once to fill them in. On Shopify, countries and cities need an app that may read customer addresses; without that the rest still works.

---

[Back to the README](../README.md)
