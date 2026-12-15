# Newsletter first

Inboxmill is a newsletter app for anyone: a writer, a club, a studio, a shop. Today it reads as if every owner had a shop. This change makes the plain newsletter the default and lets the shop parts appear once a shop is connected.

## Rule

"A shop is connected" means `getShop()` returns a row. Without one:

- **Menu:** Reviews (product reviews) is hidden. The "Customers" group is called "People".
- **Flows:** the "New flow" dialog offers only triggers that need no shop: someone subscribes, gets a tag, a date, a custom event. The ready-made flows that need a shop (cart, browse, wish list, order, review, cross-sell, refill, win-back) are hidden, with one line saying more come with a shop. The welcome flow is general (no best sellers). With a shop, a second "Welcome for a shop" flow keeps the old one with best sellers.
- **Email editor:** product, products for each person, their order, discount code, ask for a review and reviews blocks are not offered. The discount code setting is hidden. Blocks already in an email keep working.
- **Filters:** the Orders group and the "worked out each night" group (order predictions) and "Viewed a product" are not offered. A condition already in a filter keeps its own type in the list.
- **Reports:** the first board is email, audience growth, flows, forms, mail services, other channels and social. Shop cards cannot be chosen and are dropped from a saved board. "Sales by flow" and "Sales by form" are called "Flows" and "Signups by form" without a shop.
- **Home:** already shows email tiles without a shop. No change.

Existing data never disappears: a flow with an order trigger, a filter with an order condition or an email with a product block stays as it is and can still be edited.

## Words

Texts that say "your shop" where any site is meant become "your site" or drop the shop: setup, Settings lead, Forms lead and site address, the site address error, the browser-notification step, Janus lead, the Flows lead, the workspace example, the default button label ("Read more"), the Offer starter template. Texts that only appear with a shop keep their wording. README headline: newsletters for anyone, shop features when you want them.

## Where

Pure lists, safe for the browser and tested in `tests/newsletter-first.test.ts`:

- `lib/flows/types.ts`: `SHOP_TRIGGERS`, `needsShop(trigger)`.
- `lib/flows/library.ts`: `readyFlows(shop)`; a ready flow needs a shop when its trigger does or an email shows products, an order or a review request.
- `lib/email/blocks.ts`: `SHOP_BLOCKS`.
- `lib/contacts/filter-types.ts`: `SHOP_CONDITIONS`.
- `lib/reports/cards.ts`: `SHOP_CARDS`, `firstCards(shop)`, `cardsFor(chosen, shop)`; `readBoard(userId, shop)`.

The MCP tool `list_ready_flows` lists only the flows that fit, and `create_ready_flow` refuses a shop flow without a shop, as the page does.

No migration.
