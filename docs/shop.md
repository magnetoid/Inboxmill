# Connecting your shop

<img src="screenshots/settings-shop.png" alt="The shop panel in Settings" width="820" />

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

---

[Back to the README](../README.md)
