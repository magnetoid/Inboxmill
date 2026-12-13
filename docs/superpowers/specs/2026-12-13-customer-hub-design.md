# A9: the customer's own page

A page where a customer sees their orders, their wish list, what they looked at and what they can review, without a password.
And a wish list on the shop's site, with emails that start from it.

## Turning it on

Setting `hub.on`, off by default: it is a public page. Settings → "Customer page" turns it on, shows its address
(`<workspace>/account`, to link to from the shop) and the line that puts a wish list button on a product page.
While it is off, the page says so, the buttons do not appear, and `{{account_url}}` is empty.

## Who gets in

Two levels, because emails get forwarded.

1. **Link** from an email (`{{account_url}}`, token `{k: "a", s: contact, l: when}`, 7 days). Shows the wish list and
   what they choose to get by email. Never orders or what they looked at: "See your orders" sends a code to the address on file.
2. **Code**: six digits by email, 10 minutes, five tries. Shows everything.

- `/a/[token]` is a page with nothing in it but a check: it sets the session and goes on to `/account`. An old link goes to the page that asks for a code.
  A link never lowers or replaces a session made with a code for the same person.
- Session: a signed cookie `im_hub` (`{k: "h", s: contact, l: "<level>.<when>"}`), HttpOnly, SameSite=Lax, 30 days. Only for this host, so a workspace's
  customers are its own. Each kind of token is good for one thing only: a link cannot be put in as a cookie.
- Codes: table `hub_codes` (email, hash of the code, made, sent, tries, used). A row is written whoever the address belongs to, and the worker sends the
  email, so neither the answer nor the time it takes says who is a customer. At most 3 in 15 minutes and 10 a day for one address, 300 an hour in all.
  With five tries each that is 50 guesses a day in a million. Only the newest code works. The code's hash includes the row's id and the app's secret.
- The code goes to anyone whose address works, subscribed or not (`mayGetOrderEmail`): they asked for it.
- Rows go after a day.

## The page

`/account`, in the customers' language, with the shop's logo. Sections, left out when empty except the wish list:

- **Orders** (level 2): the last 20, with date, state in plain words, items, total, the tracking link, and "Write a review" when there is something to review.
- **Wish list**: picture, name, price (and the price before, if it dropped), sold out or not, a link to the product, "Remove".
- **You looked at** (level 2): from the last 30 days.
- **Emails**: the topics, as on the preferences page. Someone who unsubscribed is told so, and is not signed up again here.
- "Sign out".

Nothing here shows the address, the phone or the payment. The email address is shown with its middle hidden on level 1.

## The wish list

Table `wishlist_items`: product, and the contact or the visitor (a browser we do not know yet). One per person and product.

- `<div data-inboxmill-wish></div>` becomes a button with a heart. `data-product` names another product than the page's own, for lists.
- With consent, `POST /api/site/wishlist` keeps it: `{v, url, add|remove: product}`, or neither to read the list. The answer is the list
  (id, SKU and address of each product), so the hearts are right on every page and after "Remove" on the customer's page.
- Without consent the list stays in the browser's own storage and is sent when consent comes. Putting something on a wish list is not a yes to tracking.
- When a browser becomes a contact (a signup through a form) its list becomes theirs. When only a link from an email names it, what was there before
  stays with the browser, as with everything else it did.
- At most 200. Only products the shop's list knows: the button does not appear for others.

## Flows

- `wishlist` `{days}`: the newest thing on someone's list has been there so long and they did not buy it. About that one product (`{{product}}`),
  entry key `wish:<item>`. Not again for the same item.
- `wishlist_low` `{left}`: something on the list is almost sold out: `left` or fewer, more than none. Entry key `wishlow:<item>`. Needs the number in stock
  (`products.stock`, with `stock_at` for when it last changed): WooCommerce when it counts stock, Shopify, Payload. Vendure and Medusa do not say.
  Only numbers that changed in the last two days count, so turning a flow on does not write to everyone at once.
- `price_drop` now also starts for what is on the wish list, however long ago it was put there.
- A flow stops when the person orders the product or takes it off the list. Not again within 3 days for `wishlist_low`, as with price drops.
- Products in emails: source `wishlist`, "what is on their wish list". Ready-made flows: "Still on your wish list", "Almost sold out".

## Filters, agents, API

- Filter "did something": `wishlist`, "put something on their wish list", with `product`. Counts what is on it now.
- The contact page shows the list. `get_contact` gives it to agents. Tool `list_wishlists`: the products most people wait for. API `GET /wishlists`.
- Webhook event `wishlist.added`, for known contacts.

## Migration 0045

`hub_codes`, `wishlist_items`, `products.stock`, `products.stock_at`. Only adds.

## Left out

The page inside the shop's own site, changing an address or an order, returns, several wish lists, sharing a list.
