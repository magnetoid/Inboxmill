# A5: product reviews

Customers are asked how they like what they bought, the owner decides what is shown, and the shop's pages and emails show it.

## Who can write one

Only someone who bought the product, from a link in their own email or text. The link is signed and names the order and the person
(`{k: "r", s: order, l: contact}`), so every review is about a real purchase. There is no form for strangers: it would bring spam and
reviews nobody can check. One review per person and product; writing again changes it, and it waits for the owner again.

- `app/r/[token]`: the products of the order, each with stars, title, words, up to three pictures and the name to show. In the customers' language.
  Opening it changes nothing. `?p=<product>&stars=4` fills in what was clicked in the email.
- `POST /api/reviews/[token]`: one review, as a form with pictures. At most 10 a minute from one address, three pictures of 8 MB.
  Pictures are turned and drawn again (`sharp`), which also takes out where and when they were taken.
- Only orders that count (paid for), and only products the shop still lists.

## What happens to it

`pending` → `published` or `rejected`. Publishing, turning down, answering and deleting need the "send" right, since they change what the public
sees. Setting `reviews.publish`: `wait` (default) or `now`. There is no "only good ones by themselves": choosing by stars hides bad reviews, which
the law forbids in many countries, and the screen says so.

The shop's answer is shown under the review. An agent can suggest one; it waits for the owner (`approvals`, kind `review_reply`), who approves
exactly what they saw. Agents cannot publish, turn down or delete.

## Asking

- Block `ask_review`: the products of the person's order that they have not reviewed, each with five stars that lead to the page.
  Left out when there is nothing to ask. An email of a flow about an order is then not sent at all
  (`skipped`, with the reason). A flow marked “About an order” cannot ask: that also goes to people who never agreed to advertising,
  and asking for a review counts as advertising in many countries.
- `{{review_url}}`: the same page as a link, for buttons and texts.
- The ready-made flow "How do you like it?" uses the block, and sends to people only once for each order.
- A thank-you code, if the owner turns it on: shown on the page after the first review of an order, made in the shop then, works once.
  One per order, whatever the stars, and the page says it does not depend on them. If the shop does not make it, the thanks come without it.

## On the shop's site

Two places the owner puts on the product page: `<div data-inboxmill-stars></div>` (average and number) and `<div data-inboxmill-reviews></div>`
(the list, ten at a time). The product is the one the page names, or `data-product` (SKU, id or address). The script asks
`GET /api/site/reviews` only when a place is there. It needs no consent: nothing about the visitor is sent or kept. Words are written as text,
never as HTML. For Google it adds a `Product` with `aggregateRating` and `review` as JSON-LD, unless the page already has a rating.

## In emails and filters

- Block `reviews`: reviews the owner picks, kept as their ids. Their words are read when the email is made, and only while published:
  one that was changed, turned down or deleted since then is left out. Nobody can write a review into an email by hand.
- "Did something" gets `review` ("wrote a review") with `rating` and `product`: "wrote a review, at least 1 time, rating at most 3".
- Webhook event `review.written`.

## Agents

`list_reviews` (read; by product, stars and state, with averages), `request_review_reply`. In `prepare_campaign`: `ask_review`, and
`{"type":"reviews","reviews":["id"]}`. API: `GET /reviews`, `POST /reviews/:id/reply-request`.

## Migration 0044

`reviews`, `review_thanks`, `media.origin` ('owner' or 'review'; the library shows only the owner's). Only adds.

A deleted contact's reviews stay without a name.

## Left out

Importing reviews from another app, questions and answers, reviews of the shop itself, reviews from people who did not buy.
