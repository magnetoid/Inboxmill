# A7: forms and the shop's site

Who sees a form, new kinds of forms, a one-click survey in emails, pages of our own for signing up, product picks on the
shop's site, and a gallery of designs. Everything stays in the one script (`lib/site/script.ts`) and the one form editor.

## Who sees a form

`forms.trigger` gets `who`, all of it optional; what is set must all be true. Checked in the browser, so `/api/site/forms` stays the same for everyone.

- `visitor`: `new` or `returning`. Returning means seen on an earlier day. We may remember that only with consent, so without it everybody is new.
- `device`: `phone` (narrower than 768) or `computer`.
- `source`: `utm_source` of this visit, kept for the visit only (`sessionStorage`).
- `cartMin`, `cartMax`: what is in the cart. Asked of the shop itself (`/cart.js` on Shopify, the Store API on WooCommerce), or told by the page
  with `inboxmill.push(["cart_total", 45])`. Unknown: the form does not show.
- `countries`: by the browser's time zone. The server sends the zones of those countries, not the visitor's address. Near enough for a form, not for law.

Exit and scroll exist already. `content.teaser`: after somebody closes the form a small tab with these words stays, and opens it again.

## Games

`content.wheel.game`: `wheel` (default, as before), `scratch`, `gift`. Same prizes, same one draw on the server for each person and form (`form_prizes`),
same fields for emails. Only how it is shown differs: scratch a card, or open one of three boxes. Both also work with the keyboard.

## Quiz

`content.quiz`: up to 6 questions with 2 to 6 answers; each question has a key, each answer may name up to 6 products. Questions first, then the email, then
the result: the products named most often by the answers, at most 3, else best sellers. The answers go to the contact's fields (`quiz_<key>`) under the rule
for names: only for somebody new or from their own browser. Answers are checked against the form; the result says nothing about who is a contact.

## Survey in an email

Block `survey`: a question and `nps` (0 to 10), `stars` (1 to 5) or `choice` (2 to 5 words), and the contact field the answer goes to: `survey_<field>`, so nothing else is overwritten.
Each answer is a signed link (`{k: "q", s: send, l: [block, number, kind, question, answer, field]}`, so editing the email later changes nothing about it) to `/q/[token]`. Mail scanners open links, so opening counts nothing:
the page itself sends the answer once it runs in a browser, thanks the person, and asks for a few words, which may be left out.
A later click changes the answer. Table `survey_answers`, one row for each send and block. The report shows the score and the words.

## Landing pages

Table `landing_pages`: name, slug, title, description, status (`draft`, `live`, `paused`), blocks. `/p/<slug>` on the workspace's address.
Same block editor as emails, without what needs a person or a feed (products, order, review request, coupon, survey, posts), plus a block `form` that places an embedded form. Going live needs that form live.
The page is on the app's own address, so it may run only our own script (CSP) and its HTML is cleaned like in emails. It is not shown when paused: 404.
Opening is counted on the server without a cookie, leaving out robots, pages fetched ahead and signed-in users; signups from its address are counted too.
It is saved with a button, not by itself, because a live page is there for everyone.

## Product picks on the shop's site

`<div data-inboxmill-picks="for_you|viewed|best_sellers|newest">`, with `data-title` and `data-max`. `POST /api/site/picks`. Known contact: as in emails.
With consent but unknown: from what this browser looked at. Without consent: what goes with the product of the page, else best sellers; `viewed` stays empty.
Only on the owner's sites, only products on sale.

## Gallery

`lib/site/form-designs.ts`: ten ready designs with words, colours, game and when it shows. "New form" starts with them. Words are in the customers' language.

## Agents and API

`create_form` takes `design`; `update_form` takes who sees it and the teaser. Games and quizzes stay the owner's, as the wheel is.
`list_landing_pages`, `create_landing_page`, `update_landing_page` (never a live one), `get_survey_results`. Going live is the owner's.

## Migration 0046

`landing_pages`, `survey_answers`. Only adds.

## Left out

Several pages in one landing page, own domains for them, A/B tests of them, image uploads by visitors, quiz logic that skips questions.
