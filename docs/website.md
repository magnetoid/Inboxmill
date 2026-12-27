# Forms, landing pages and tracking

<img src="screenshots/form-editor.png" alt="The form editor with a live preview" width="820" />

<img src="screenshots/shop-popup.png" alt="The popup as a visitor sees it on the shop" width="820" />

Forms → **Add to your site** gives you one script tag. Paste it into every page of your shop, just before the closing `body` tag:

```html
<script async src="https://your-address/s.js"></script>
```

**Forms.** Make a form under Forms, choose when it shows (after some seconds, after scrolling, or when the visitor is about to leave), and press **Go live**. It appears on the site without touching the site again. An embedded form sits where you paste its `<div data-inboxmill-form="…"></div>` tag.

**Start from a design.** **New form** offers ready designs: a welcome offer, one for people about to leave with a full cart, a prize wheel, a scratch card, gift boxes, a product quiz and more. Each brings its words, colours and when it shows, and stays a draft until you put it live. Designs with prizes have no codes in them: make the codes in your shop and write them in.

**Who sees it.** A popup, slide-in or bar can be kept for some visitors: people here for the first time or back on a later day, phones or computers, a cart worth at least or at most some amount, a source (the `utm_source` of the link they came with), and countries. Everything you choose must be true. This is decided in the visitor's browser:

- Telling a returning visitor from a new one needs their yes to cookies. Without it everyone counts as new.
- Shopify and WooCommerce say themselves what is in the cart. On another shop call `inboxmill.push(["cart_total", 45])` when it changes; until then a form with a cart rule stays hidden.
- Countries are told from the clock of the device, not from the visitor's address. That is good enough for an offer, not for a legal rule.

**A tab that stays.** With a few words under "Tab that stays after closing", somebody who closes the form keeps a small tab in the corner that opens it again.

**Prizes.** People who sign up can spin a wheel, scratch a card or open one of three boxes. The prize is drawn once for each person, on the server, so the page never holds the codes or the odds.

**Quiz.** Ask up to six questions before the email and point each answer at products. People see up to three products their answers point to most, or your best sellers. Answers are kept on the contact as `quiz_<name>`, for filters and emails.

**Your shop's address.** In the same dialog, add the address of each site that carries the script (for example `shop.example.com`). Inboxmill records activity only from these sites, and links in your emails tell only these sites who clicked. Forms show on any site that has the script.

**Confirm by email** is on for new forms: a new person gets one email with a button and is subscribed only after pressing it. Switch it off per form to subscribe people at once. Someone who unsubscribed can only come back by confirming from their own inbox; bounced addresses and people who reported spam are never changed. The confirmation email is sent by the worker a few seconds after the signup. One address gets at most three of them, the link works for seven days, and people who never confirm are removed after 30 days.

**Tracking and cookies.** Forms show straight away. Recording what a visitor looks at uses a first-party cookie (`im_v`, one year), so it starts only when your cookie banner tells Inboxmill the visitor agreed:

```html
<script>
  window.inboxmill = window.inboxmill || [];
  window.inboxmill.push(["consent", true]);
</script>
```

If your shop needs no consent for this, add `data-consent="granted"` to the script tag and recording starts at once.

What is recorded: page views (address without the part after `?`, and the page title) and product views. A product is read from the page's schema.org `Product` data, which most shop systems add by themselves, or you can send it: `inboxmill.push(["product", { id: "sku-1", name: "Sencha", price: 12.5 }])`. On a site that changes pages without reloading, call `inboxmill.push(["page"])` after each change.

Carts, for abandoned-cart flows: on WooCommerce the script notices by itself when something goes into the cart and when the checkout page opens. On any other shop, call `inboxmill.push(["cart", { id: "sku-1", name: "Sencha", price: 12.5 }])` when something is added, and `inboxmill.push(["checkout"])` on the checkout page. Only carts of people Inboxmill knows (who signed up, or came from an email link) can start a flow. Activity is kept for 180 days and shows on each contact's page.

A visitor becomes a known contact when they sign up through a form, or when they click a link in one of your emails that leads to one of your sites.

## Landing pages

Forms → **New page** makes a page of its own for signing up, at `https://your-address/p/<name>`. Use it in an ad, a post or a QR code; it needs no shop. You build it from the same blocks as emails, plus the form that stands on it. Blocks made for one person or only for emails are left out. The page can go live once its form is live, and its address answers "not here" again when you pause it.

The list shows how often each page was opened and how many signed up there. Opening is counted without cookies; robots and your own visits while signed in are left out.

## Products on your pages

Place this where products should appear, on any page with the script:

```html
<div data-inboxmill-picks="for_you"></div>
```

Instead of `for_you` you can write `viewed` (what this visitor looked at lately), `best_sellers` or `newest`. `data-max="6"` shows up to six (1 to 12, normally 4), and `data-title="Good with this"` sets your own heading; an empty `data-title` leaves it out.

`for_you` needs a connected shop. A contact gets products picked as in emails. An unknown visitor who agreed to cookies gets what goes with the things they looked at. Everyone else gets what goes with the product on the page, then your best sellers. `viewed` stays empty without that yes. Products that are sold out are not shown, and no product appears twice on a page.

## Good to know

**Behind a reverse proxy.** The public endpoints limit requests per visitor address, read from the last entry of `X-Forwarded-For`. If two or more proxies sit in front of Inboxmill, set `SITE_PROXY_HOPS` to that number. With Docker Compose, put it in `.env` and run `docker compose up -d` again.

---

[Back to the README](../README.md)
