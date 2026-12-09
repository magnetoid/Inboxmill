# Forms and tracking on your shop's site

<img src="screenshots/form-editor.png" alt="The form editor with a live preview" width="820" />

<img src="screenshots/shop-popup.png" alt="The popup as a visitor sees it on the shop" width="820" />

Forms → **Add to your site** gives you one script tag. Paste it into every page of your shop, just before the closing `body` tag:

```html
<script async src="https://your-address/s.js"></script>
```

**Forms.** Make a form under Forms, choose when it shows (after some seconds, after scrolling, or when the visitor is about to leave), and press **Go live**. It appears on the site without touching the site again. An embedded form sits where you paste its `<div data-inboxmill-form="…"></div>` tag.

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

**Behind a reverse proxy.** The public endpoints limit requests per visitor address, read from the last entry of `X-Forwarded-For`. If two or more proxies sit in front of Inboxmill, set `SITE_PROXY_HOPS` to that number.

---

[Back to the README](../README.md)
