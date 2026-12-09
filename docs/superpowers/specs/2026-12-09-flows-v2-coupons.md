# P7: Flows v2 and coupons

## Goal

Flows can branch, can start on more things (an abandoned cart, an abandoned product view, a date, a custom event), and can be entered again for each new occasion. Emails can carry a discount code made in the shop.

## Rulings

1. **Branches are a `split` step** with a filter and two step lists, `yes` and `no`. Branches can hold any step, including another split (at most 3 deep). After a branch ends, the person carries on with the step after the split. The old `check` step ("leave unless") stays.
2. **Position is a step id**, not an index. `flow_runs.step_id` (text, null = legacy) names the next step; an empty string means the end. Existing runs keep `step` (an index into the top level) and move to `step_id` the first time the engine touches them. Steps are found by walking the tree; a step that was removed while someone waited on it ends the run with the reason "The step they were waiting at was removed.".
3. **Entering again.** `flow_runs.entry_key` (text, default `''`). The unique index becomes (flow, contact, entry_key). `subscribed`, `tag_added`, `order_placed` and `no_order` keep the key `''`, so a person goes through them once, as before. The new triggers use a key per occasion. Nobody is in the same flow twice at the same time: a new entry is skipped while an earlier run of that flow is still waiting.
4. **No carts table.** A cart is what the site script reports: `add_to_cart` and `checkout` site events (two new values of the `site_event_kind` type). The script gains the commands `inboxmill.push(["cart", product])` and `inboxmill.push(["checkout"])`, and hooks WooCommerce's own `added_to_cart` event when jQuery is on the page.
5. **Triggers.** Checked by a worker round every 15 minutes, except `event`, which enters at once.
   - `cart_abandoned {hours}` (1–72): the contact's last `add_to_cart` is older than `hours`, and no paid order was placed after it. Key: `cart:<id of that event>`.
   - `browse_abandoned {hours}` (1–72): the contact's last `product_view` is older than `hours`, with no `add_to_cart` and no paid order after it. Key: `browse:<that event's day>`. At most one a day.
   - `date {field, days_before}`: once a year on a date in a custom field (`YYYY-MM-DD` or `MM-DD`), or on the anniversary of signing up (`field: "created_at"`). `days_before` 0–30. Key: `date:<year>`. People with no valid date are skipped.
   - `event {name}`: a custom event with that name (REST API `POST /api/v1/events`). Key: `event:<event id>`.
   - Only events from the last 7 days count, so turning a flow on does not reach back to old carts.
6. **Coupons: one code per campaign, not per person.** An email's settings get "Add a discount code" with a type (percent or fixed amount), an amount and days valid. The code is made in the shop when the campaign starts sending (by the owner, or when the owner approves an agent's request). For a flow email, it is made when the flow is turned on. `{{coupon}}` in the email shows it. A code per person would mean one shop call per recipient, and would leave hundreds of codes behind for a large list.
   - WooCommerce: `POST /coupons`, one use per customer. Shopify: `discountCodeBasicCreate`, which needs the `write_discounts` access scope. Vendure and Medusa: not yet; the editor says so.
   - Agents may add a coupon to a draft, but it is made only at the owner's start or approval, like sending.
   - A campaign that uses `{{coupon}}` with no coupon set is refused at send time.
   - A failed shop call stops the start with the shop's words; nothing is sent.
7. **Agents.** `create_flow`/`update_flow` take the new triggers and split steps; `update_campaign` takes `coupon`. Turning a flow on stays the owner's job.

## Not in P7

Per-person coupon codes, coupons for Vendure and Medusa, carts read from the shop's own API, and "wait until" steps.
