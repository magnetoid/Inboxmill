# Flows

<img src="screenshots/flow-editor.png" alt="A welcome flow with an email step and an SMS step" width="820" />

The quickest start is Flows → **Ready-made flows**: fifteen flows with their emails already written, in your customers' language. Welcome, cart, browsing, two for wish lists, order confirmation, on its way, thank you, "How do you like it?", what goes with it, running out, win-back, a goodbye to people who stopped reading, birthday and best customers. Picking one makes a draft: read it, change the words, then turn it on.

To build your own: Flows → **New flow**. Give it a name and choose what starts it:

- **Someone subscribes**: through a form, added by hand or by an agent. People you import from a file do not start it.
- **Someone gets a tag.**
- **Someone places an order**: a paid order your connected shop reports, placed in the last 7 days, from a subscribed contact. Once per person, or tick "For every order".
- **An order is on its way**, **is delivered**, **is cancelled**, or **money for it is given back**: as your connected shop reports it, once for each order. What each shop can report is in [Your shop](shop.md#orders-on-their-way).
- **Something they bought runs out**: Inboxmill learns from your orders how long a product lasts, and reminds people that many days before. It needs at least three people who bought the same product again. Checked once a night.
- **Someone has not ordered for a while**: checked once a night.
- **Someone leaves items in their cart**: their last add-to-cart is that many hours old (1 to 72), and no paid order came after it. Needs the [site script](website.md) on the shop. Checked every 15 minutes.
- **Someone looks at a product and does not buy**: their last product view is that many hours old, and they put nothing in the cart and ordered nothing since. At most once a day per person.
- **Something waits on a wish list**, or **is almost sold out**: needs the [wish list button](customer-page.md). Checked every 15 minutes.
- **A date comes round each year**: a date in a contact field, written `YYYY-MM-DD` or `MM-DD` (a birthday, a renewal), or the day they signed up. Can start up to 30 days before. The day goes by the time zone of your quiet hours, which you set in Settings. 29 February comes on 28 February in other years.
- **A custom event happens**: an event your own app sends to the [API](api.md), such as "Started trial".

Only carts and views from the last 7 days count, so turning a flow on does not write to people about old carts.

## Messages about an order

An order confirmation or "your parcel is on its way" is something every customer waits for, not only subscribers. For a flow that starts with an order or a custom event, tick **About an order**. Its messages then:

- also go to people who never subscribed or who unsubscribed. A buyer Inboxmill does not know yet is kept as "Customer, not subscribed" and gets nothing else until they sign up;
- carry no unsubscribe link, and do not count toward the message limit;
- still never go to an address that bounced or reported spam. SMS and WhatsApp still need that person's agreement.

Such a flow cannot hold product picks, discount codes or a request for a [review](reviews.md), and nobody can be held back from it. What counts as a message about an order is decided by the law in your country, so Inboxmill asks you to confirm it, and only you can tick it, not an agent.

In the email, the **Their order** block shows what was bought and the total. Personal fields: `{{order_number}}`, `{{order_total}}`, `{{order_date}}`, `{{order_refund}}`, `{{tracking_number}}`, `{{carrier}}` and `{{tracking_url}}`. `{{review_url}}` is the page where they [review](reviews.md) that order, and `{{account_url}}` the person's [own page](customer-page.md). A button that links to `{{tracking_url}}` is left out when the shop gave no tracking link.

## Steps

Then add steps. They run from top to bottom:

- **Wait** minutes, hours or days.
- **Email**: written in the same editor as a campaign. It goes to each person when they reach the step.
- **SMS**, **WhatsApp**, **Notification**: see the next section. A person who did not agree to that channel skips the step and goes on.
- **Wait until they act**: until they order, click in an email, or your app reports an event, but at most as long as you say. Then they go on either way; put a split after it to treat the two differently.
- **Wait for a time**: until a time of day on the days you choose, in the time zone of your quiet hours. "Weekdays at 9:00" keeps an email out of the weekend. As the first step of a flow for a date, it lets people who come in later that day go on at once.
- **Change the contact**: set or empty a field, put a tag on or take one off, or stop a topic. A tag put on here can start another flow, at most once a day for a person, so two flows cannot chase each other.
- **Tell the team**: an email to one person of your team, with your words and a link to the contact. At most 50 a day from one step.
- **Webhook**: sends the contact, and the order or event the flow is about, to one of your [webhook addresses](api.md#webhooks).
- **Condition**: a filter, looked at when the person reaches it. People who match go on, the others leave the flow.
- **Split**: sends some people down the **yes** branch and the others down the **no** branch: by a filter, by what started the flow (what the order or cart is worth, a product in it, a property of your event), or at random. Each branch has its own steps; both then go on with the step after the split. Splits can sit inside branches, up to 3 deep.

### Testing two ways

Split at random and tick **Pick the better branch by itself**. Choose what better means (clicks, opens or orders) and how many people each branch needs first. People count three days after the split. Once the difference is too large to be luck, or after four times as many people, the better branch wins and everyone new takes it. The card shows how it stands; **Start over** forgets the counts. Changing the share or the question starts over too.

## Who gets in, and who leaves

Above the steps, **Who gets in, and who leaves** holds the rules of the whole flow:

- only people who match a filter, or only orders, carts, products or events of one kind;
- leave as soon as they order, or once they match a filter. Use the first for a cart flow: nobody wants a reminder for something they just bought;
- how often a person may come in: once, every time, or at most once in some days. Without a choice it is as usual for that start, see below.

## Numbers on the steps

Each step shows how many people came, what its messages did, and for emails the opens, clicks and sales. **Waiting** opens the list of people who wait there now; you can take someone out. Steps count people from the day this came to your Inboxmill; messages from before are counted too.

An email in a flow can carry a discount code: see [Campaigns](campaigns.md#discount-codes). The code is made in your shop when you turn the flow on.

**Turn on** makes the flow live. A live flow cannot be changed: **Pause** it first. Pausing works at once, also for people who are being moved at that moment. While paused, people wait where they are and go on when you turn it on again. What you should know:

- Unless you set how often a person may come in: when someone subscribes, gets a tag or stops ordering, a person goes through a flow once. With carts, browsing, dates and events, a person comes back in for each new cart, day, year or event, but is never in the same flow twice at once.
- Someone whose **Wait for a time** ended more than 15 minutes before you turn the flow on again waits for the next such time, so nobody gets your nine o'clock email at night. The same goes for emails that were queued more than 15 minutes earlier but had not gone out when you paused. In a flow for a date, whoever should have heard this morning still hears the same day. All other waits that ended meanwhile go on at once.
- When a step goes wrong, it is tried again after 10 minutes, 1 hour, 6 hours and a day. If it fails the fifth time too, the person leaves the flow, and their contact page says why.
- People who were waiting in a flow before branches existed carry on from where they were.
- Someone who unsubscribes, bounces or reports spam gets no further email from it.
- An email step opens its full report.
- The worker moves people along once a minute, so a step can be up to a minute late.
- Agents can build and change flows that are not live, branches and discount codes included, and can pause a live one. Only you turn a flow on.

---

[Back to the README](../README.md)
