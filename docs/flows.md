# Flows

<img src="screenshots/flow-editor.png" alt="A welcome flow with an email step and an SMS step" width="820" />

The quickest start is Flows → **Ready-made flows**: thirteen flows with their emails already written, in your customers' language. Welcome, cart, browsing, order confirmation, on its way, thank you, "How do you like it?", what goes with it, running out, win-back, a goodbye to people who stopped reading, birthday and best customers. Picking one makes a draft: read it, change the words, then turn it on.

To build your own: Flows → **New flow**. Give it a name and choose what starts it:

- **Someone subscribes**: through a form, added by hand or by an agent. People you import from a file do not start it.
- **Someone gets a tag.**
- **Someone places an order**: a paid order your connected shop reports, placed in the last 7 days, from a subscribed contact. Once per person, or tick "For every order".
- **An order is on its way**, **is delivered**, **is cancelled**, or **money for it is given back**: as your connected shop reports it, once for each order. What each shop can report is in [Your shop](shop.md#orders-on-their-way).
- **Something they bought runs out**: Inboxmill learns from your orders how long a product lasts, and reminds people that many days before. It needs at least three people who bought the same product again. Checked once a night.
- **Someone has not ordered for a while**: checked once a night.
- **Someone leaves items in their cart**: their last add-to-cart is that many hours old (1 to 72), and no paid order came after it. Needs the [site script](website.md) on the shop. Checked every 15 minutes.
- **Someone looks at a product and does not buy**: their last product view is that many hours old, and they put nothing in the cart and ordered nothing since. At most once a day per person.
- **A date comes round each year**: a date in a contact field, written `YYYY-MM-DD` or `MM-DD` (a birthday, a renewal), or the day they signed up. Can start up to 30 days before. Dates are read in UTC.
- **A custom event happens**: an event your own app sends to the [API](api.md), such as "Started trial".

Only carts and views from the last 7 days count, so turning a flow on does not write to people about old carts.

## Messages about an order

An order confirmation or "your parcel is on its way" is something every customer waits for, not only subscribers. For a flow that starts with an order or a custom event, tick **About an order**. Its messages then:

- also go to people who never subscribed or who unsubscribed. A buyer Inboxmill does not know yet is kept as "Customer, not subscribed" and gets nothing else until they sign up;
- carry no unsubscribe link, and do not count toward the message limit;
- still never go to an address that bounced or reported spam. SMS and WhatsApp still need that person's agreement.

Such a flow cannot hold product picks or discount codes, and nobody can be held back from it. What counts as a message about an order is decided by the law in your country, so Inboxmill asks you to confirm it, and only you can tick it, not an agent.

In the email, the **Their order** block shows what was bought and the total. Personal fields: `{{order_number}}`, `{{order_total}}`, `{{order_date}}`, `{{order_refund}}`, `{{tracking_number}}`, `{{carrier}}` and `{{tracking_url}}`. A button that links to `{{tracking_url}}` is left out when the shop gave no tracking link.

## Steps

Then add steps. They run from top to bottom:

- **Wait** minutes, hours or days.
- **Email**: written in the same editor as a campaign. It goes to each person when they reach the step.
- **SMS**, **WhatsApp**, **Notification**: see the next section. A person who did not agree to that channel skips the step and goes on.
- **Condition**: a filter, looked at when the person reaches it. People who match go on, the others leave the flow.
- **Split**: a filter that sends people who match down the **yes** branch and the others down the **no** branch. Each branch has its own steps; both then go on with the step after the split. Splits can sit inside branches, up to 3 deep.

An email in a flow can carry a discount code: see [Campaigns](campaigns.md#discount-codes). The code is made in your shop when you turn the flow on.

**Turn on** makes the flow live. A live flow cannot be changed: **Pause** it first. While paused, people wait where they are and go on when you turn it on again. What you should know:

- When someone subscribes, gets a tag or stops ordering, a person goes through a flow once. With carts, browsing, dates and events, a person comes back in for each new cart, day, year or event, but is never in the same flow twice at once.
- People who were waiting in a flow before branches existed carry on from where they were.
- Someone who unsubscribes, bounces or reports spam gets no further email from it.
- Each step shows how many messages it sent. An email step opens its full report.
- The worker moves people along once a minute, so a step can be up to a minute late.
- Agents can build and change flows that are not live, branches and discount codes included, and can pause a live one. Only you turn a flow on.

---

[Back to the README](../README.md)
