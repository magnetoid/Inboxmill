# Customer page and wish lists

A page where your customers see their orders, their wish list and what they can review, without a password. And a button that puts a product on that wish list, with emails that follow from it.

It is off until you turn it on: Settings → **Customer page** → **Set up**. The same place has the page's address, to link to from your shop, and the line for the button.

## How customers get in

- **With a code.** On the page they type their email address and get six digits by email. The code works once, for ten minutes. The page says the same whether the address is a customer's or not, so nobody can use it to find out who shops with you. This needs a connected [mail provider](mail-providers.md).
- **From an email.** A button with the link `{{account_url}}` opens each person's own page, for a week after the email went out. Because emails get forwarded, it shows only the wish list and the email choices; for orders and what they looked at, the page asks for a code first.

A browser stays signed in for 30 days, or until they sign out. While the page is off, a button that links to `{{account_url}}` is left out of emails, and the check before sending warns you.

## What the page shows

- **Orders**: the last 20, with what was bought, where the order is, the tracking link, and a link to [review](reviews.md) it. What each shop can report is in [Your shop](shop.md#orders-on-their-way).
- **Wish list**: price, the price before if it went down, and whether it is sold out.
- **You looked at**: from the last 30 days, with the [site script](website.md).
- **Emails from us**: your topics, to tick or untick. Someone who unsubscribed is not signed up again here.

It is in your customers' language and shows your logo. It never shows a postal address, a phone number or how they paid.

## The wish list button

With the site script on your shop, put this in the template of the product page:

```html
<div data-inboxmill-wish></div>
```

In a list of products, name each one by its SKU and show only the heart:

```html
<div data-inboxmill-wish="icon" data-product="SKU"></div>
```

The button takes the font and colour of your page. It does not appear for a product your connected shop does not list. On a site that changes pages without reloading, call `inboxmill.push(["page"])` after each change.

Without cookie consent the list stays in the visitor's own browser; pressing a heart is not a yes to tracking. With consent it is kept in Inboxmill, up to 200 products, and belongs to the person once they sign up through a form.

## Emails from wish lists

Two [flows](flows.md) are ready-made: **Still on your wish list**, three days after, and **Almost sold out**, when three are left. To build your own, a flow can start when:

- **something waits on a wish list** for some days and was not bought. Someone who adds ten things in one evening gets one email about the newest, not ten;
- **something on a wish list is almost sold out**: the number you choose, or fewer. Works with WooCommerce when it counts stock, Shopify and Payload. Vendure and Medusa do not report a number;
- **a product gets cheaper**: counts what is on wish lists too.

A person leaves the first two as soon as they order the product or take it off their list.

In any email, the products block can show **Their wish list**. Filters have "Did something" → **Put something on their wish list**, also for one product. The contact's page shows their list, and Settings the products most people wait for.

## Agents

Agents can read the most wished-for products and a contact's list, and prepare flows and filters with them. The [webhook](api.md#webhooks) event is `wishlist.added`.

---

[Back to the README](../README.md)
