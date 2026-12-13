# Product reviews

Customers say what they think of what they bought, you decide what is shown, and your shop's pages and emails show it. Needs a [connected shop](shop.md).

## Asking for a review

Flows → **Ready-made flows** → **How do you like it?** asks two weeks after an order is sent. Read it, change the days or the words, and turn it on.

The question is the block **Ask for a review**: the products of that person's order, each with five stars. A click opens a page with that product and those stars chosen, where they can add words, up to three pictures and the name to show. The page is in your customers' language and opens only from the link in their own email.

- The block leaves out what they have reviewed already. When nothing is left, a flow about that order does not send the email at all.
- In a text message, or on a button of your own, use `{{review_url}}`.
- A flow marked [About an order](flows.md#messages-about-an-order) cannot ask for reviews: in many countries that counts as advertising.

Only people who bought a product can review it, so every review is a verified purchase. Each person has one review of a product; they can change it, and then it waits for you again.

## Deciding

**Reviews** in the menu shows what waits for you. Publish a review or turn it down, write an answer that is shown under it, or delete it. Only the owner and admins can.

**Review settings** has two choices:

- whether new reviews wait for you (as it starts) or are published at once. There is no "publish only good ones": hiding bad reviews misleads people and is against the law in many countries. Turn one down for insults, spam or someone's private details;
- a **thank-you code**: a discount code shown after the first review of an order. It is made in your shop (WooCommerce or Shopify), works once, and does not depend on the stars. The page says so before people write.

Pictures are made smaller and lose the place and time a phone writes into them. They do not show in your media library.

## On your shop's pages

With the [site script](website.md) on your shop, put these in the template of the product page:

```html
<div data-inboxmill-stars></div>
<div data-inboxmill-reviews></div>
```

The first shows the average and the number of reviews, the second the reviews, ten at a time. Both stay empty for a product without published reviews, and take the font and colour of your page. This needs no cookie consent: nothing about the visitor is sent.

The script reads which product it is from the page's schema.org data or its address. If your page has neither, or to show stars in a list of products, name it: `<div data-inboxmill-stars data-product="SKU"></div>`. On a site that changes pages without reloading, call `inboxmill.push(["page"])` after each change.

For Google, the script adds the rating and the reviews as structured data, unless the page has a rating already.

A newly published review shows within a minute.

## In emails and filters

- The block **Reviews** shows up to six published reviews you choose. If one is changed, turned down or deleted later, emails leave it out.
- Filters: "Did something" → **Wrote a review**, with the number of stars or the product. For example, people who gave at most 3 stars.
- [Webhooks](api.md#webhooks): the event `review.written`.

## Agents

Agents can read reviews and suggest an answer. It waits for your approval under the review. They cannot publish, turn down or delete one, or write a review into an email by hand.

---

[Back to the README](../README.md)
