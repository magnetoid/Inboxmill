# A4: segments v2

Fourth phase of the plan "advanced features after Klaviyo and Omnisend". A saved filter is a segment.

And/or groups already exist, three levels deep. New: what a filter can ask, how a segment grows, and a filter from a sentence.

## 1. New conditions

Filters stay `version: 1`. Every old filter gives the same SQL as before (golden file `tests/golden/filters.json`, written before the change).

| type | asks | notes |
|---|---|---|
| `did` | did something at least / at most / exactly N times, ever or in the last N days, where up to 3 properties fit | below |
| `place` | `part` country or city, `is` / `is_not` | from the person's latest order that has an address. `is_not` includes people we know no address of |
| `consent` | `channel` email, sms, whatsapp, push; `has` / `has_not` | sms and whatsapp: a number and a yes. push: a browser that agreed |
| `signup_form` | signed up through a form, or through any form | `site_events`, and `form_signups` for what was cleaned up |
| `category` | bought / did not buy from a category, ever or lately | by the category's name, letter case aside |
| `average_order` | average paid order at least / at most | only people who ordered |
| `segment` | `in` / `not_in` another saved filter | live: follows that filter. Below |
| `engagement` | score at least / at most | below |
| `moved_group` | came into a customer group in the last N days, optionally from a given group | from `group_moves` |

**`did`.** `what`: `order`, `email_sent`, `email_open`, `email_click`, `page_view`, `product_view`, `add_to_cart`, `remove_from_cart`, `checkout`, `form_submit`, or `custom` with the event's `name`. A property test is `{ property, op: is | is_not | contains | at_least | at_most, value }`:

- order: `total` (shop's currency), `product` (a product's name in it), `country`, `city`
- email: `campaign` (its name), and `link` for clicks
- site: `url`, `title`, `product` (its name), `price`
- custom: any property of the event

`at_least` and `at_most` compare numbers; a property that is not a number does not fit. Site activity and custom events are kept for 180 days, so "ever" means that for them: the screen says so.

**`segment`.** The id is kept with the name (the name only so the filter reads well; screens show the current name). `filterToSql` becomes async: it looks the referenced filters up first. Rules:

- A filter may not lead back to itself; saving one that does is refused. The lookup also stops at 5 levels.
- A reference to a filter that is gone matches nobody, for `in` and for `not_in`: fewer people are better than too many.
- Deleting a filter that something uses is refused, with a list of what uses it.
- "Stopped reading" inside a referenced filter counts as asking for quiet people, as if written in place.
- **An agent may not change a saved filter that a live flow or an unsent campaign of the owner leads to**, directly or through another filter: that would change who gets messages without approval. It makes a new one instead.
- An ad audience keeps a frozen copy, referenced filters included, as before: it never changes by itself.

**`engagement`.** `contacts.engagement`, 0 to 100, counted each night from the last 90 days: 4 for each email opened (at most 30), 10 for each email clicked in (30), 5 for each day on the site (20), 20 for each paid order (20). What is older than 30 days counts half. Opens by a machine do not count. Empty until the first count, and an empty one fits no condition. Shown on the contact's page and in `get_contact`.

Also fixed: "bought a product" took only numeric ids, so it refused every product of a Medusa shop.

## 2. Data from the shop

`orders.country` (two letters) and `orders.city`; `products.categories` (names). Left out by a connector when the shop does not say; then what is stored stays.

| | place | categories |
|---|---|---|
| WooCommerce | shipping, else billing | product categories |
| Shopify | shipping address | collections (first 10). Webhooks do not carry them |
| Vendure | shipping, else billing | collections |
| Medusa | shipping, else billing | product categories, and the collection |

Shopify may refuse addresses to an app without access to customer data: then orders are copied without them, not at all blocked.

The migration sets the shop's copy back to the start once, so older orders and products get these values. Saving an unchanged order again starts no flow and changes no credit.

## 3. Growth

- `segment_sizes (filter_id, day, people)`: each night, and when a filter is saved. Kept 400 days. `saved_filters.counted_since` moves when the filter itself changes: sizes from before that are not compared.
- The list of saved filters shows a small line and the change over 30 days. A saved filter's own page (`/audience?filter=`) shows the line large.
- `group_moves (contact_id, from_group, to_group, at)`: each night, for who is in another customer group than the night before. The first sight of a person at the first count ever is written with the same group on both sides, and is no move.
- Customer groups panel: in and out over 30 days for each group, and the biggest moves between groups.

## 4. A filter from a sentence

New filter → "Describe who you want" → Janus answers with a filter → it opens in the editor with its count → the owner changes or saves it. Nothing is saved by itself.

Janus gets the format, and the names of tags, fields, categories, events, forms, saved filters, products (the 200 changed last) and countries. No people. It answers in its own session, not in the owner's chat. The answer must pass `parseFilter`, and every id in it must exist; otherwise Janus gets one more try with the reason, then the owner gets a plain sentence. Without Janus the box says where to connect it.

## 5. Agents

`list_filter_options` (read), `prepare_filter` (read access is enough: it checks a filter, says it in words, counts it and saves nothing), `filter_growth`, `customer_group_moves` (read). `count_filter` also gives the words. `save_filter` follows the rules of §1.

## Order of work

Golden file, then tests first in `tests/segments-v2.test.ts`, `tests/segment-growth.test.ts`, `tests/filter-from-words.test.ts`, additions to `tests/shop.test.ts` and `tests/shops.test.ts`, MCP tests, one browser test. One migration.
