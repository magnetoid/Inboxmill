# A2: messages about an order, and ready-made flows

Second phase of the plan "advanced features after Klaviyo and Omnisend".

## 1. Transactional flows

`flows.transactional` (off by default). Such a flow's emails go to people who are not subscribed, carry no unsubscribe line and no `List-Unsubscribe` header, and do not count towards the message limit.

- Only for flows that start with an order (placed, shipped, delivered, refunded, cancelled) or a custom event. Another start clears the mark.
- **Still never:** an address that bounced or reported spam.
- The owner marks it, after confirming that the content is about the order and is not advertising. Agents can read the mark, never set it. Nobody is held back from such a flow (no holdout).
- Turning it on is refused when one of its emails has product picks or a discount code: that is advertising.
- SMS and WhatsApp still need the person's own yes to that channel: that is a rule about the phone, not about marketing. Notifications go to a browser that agreed, subscribed or not. Quiet hours hold for all three.
- The footer with the business name and address stays.

**Buyers who are not contacts.** While a transactional flow that starts with an order is live, a buyer without a contact gets one: `contacts.customer_only = true`, status `unsubscribed`, no entry on the suppression list. They never said no, so signing up, being added or imported later works exactly as for a new person, and clears the mark. The audience shows them as "Customer, not subscribed" and does not count them as unsubscribed.

## 2. New starts from the shop

`order_shipped`, `order_delivered`, `order_refunded`, `order_cancelled`, and `order_placed` with `every: true`. Without it `order_placed` stays as it was: once for each person.

Connectors add to `ShopOrder`: `stage` ("none" | "shipped" | "delivered"), `refundedCents`, `tracking {number, url, carrier}`, the buyer's name.

| | shipped | delivered | refunded |
|---|---|---|---|
| WooCommerce | status `completed`, or `shipped` of a shipping plugin | `delivered` of a plugin; WooCommerce has none itself | `refunds[]`, or status `refunded` |
| Shopify | fulfilled or partly | every parcel delivered | `totalRefundedSet` |
| Vendure | `Shipped`, `PartiallyShipped` | `Delivered` | settled refunds |
| Medusa | `shipped`, `partially_shipped` (fulfilled means packed) | `delivered` | `refunded_amount` |

When a flow starts (`lib/shop/sync.ts`):

- A change against what was stored. `orders.stage` is null for orders from before this phase: the first copy after the update only writes it down, so nobody gets "shipped" about an old order.
- An order seen for the first time counts when it was placed in the last 7 days. An older one only if it was known before, and at most 90 days.
- Shipped and delivered seen at once: only delivered.
- Refunded: more money back than before. Each refund is its own occasion.
- Cancelled: only an order that was paid or on hold. An unpaid cart that the shop drops is not news.

Entry key `order:<id>:<what>`. A person may be in the same order flow twice at once for two orders (index `flow_runs_one_waiting` leaves such keys out). Someone waiting in a placed, shipped or delivered flow leaves when the order is cancelled or refunded in full.

## 3. Order fields and the order block

`{{order_number}}`, `{{order_total}}`, `{{order_date}}`, `{{order_refund}}`, `{{tracking_number}}`, `{{tracking_url}}`, `{{carrier}}`: in emails, SMS, WhatsApp and notifications. The order is the one the flow is about, otherwise the person's last paid one. `{{tracking_url}}` works as a whole link, like `{{product_url}}`; a button with it is left out when the shop gave no tracking link.

Block `order`: the items with pictures, quantities and prices, and the total. In previews it shows a sample.

## 4. Running out (`replenish`)

Each night `product_gaps` is worked out: for each product, the middle of the days between two orders of the same person, divided by how many they bought. A product needs 5 such gaps from 3 people, and a gap of 5 to 365 days. A person enters `daysBefore` days before theirs runs out (gap × quantity), once for each order, at most one product in 3 days, if the product can be bought and they have not ordered it since.

## 5. Library

`lib/flows/library.ts`: 13 flows, made as drafts with their emails written in the customer language: welcome (3 emails), cart, browsing, order confirmation, on its way, thank you, review request, what goes with it, running out, win-back, goodbye to quiet people, birthday, VIP. Links go to the shop's own address. A flow whose email still links to example.com cannot be turned on. Order confirmation and "on its way" come with a note to mark them as order messages; the owner does that.

## 6. Agents

`list_ready_flows`, `create_ready_flow` (prepare), `list_refill_products`; `get_flow` and `list_flows` show `about_an_order`; the new starts, fields and block in `create_flow`, `update_flow`, `update_campaign`.

## Order of work

Tests first in `tests/transactional.test.ts`, `tests/order-flows.test.ts` and `tests/flow-library.test.ts`; one browser test. One migration.
