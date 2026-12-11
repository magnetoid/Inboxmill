# Flows

<img src="screenshots/flow-editor.png" alt="A welcome flow with an email step and an SMS step" width="820" />

Flows → **New flow**. Give it a name and choose what starts it:

- **Someone subscribes**: through a form, added by hand or by an agent. People you import from a file do not start it.
- **Someone gets a tag.**
- **Someone places an order**: a paid order your connected shop reports, placed in the last 7 days, from a subscribed contact.
- **Someone has not ordered for a while**: checked once a night.
- **Someone leaves items in their cart**: their last add-to-cart is that many hours old (1 to 72), and no paid order came after it. Needs the [site script](website.md) on the shop. Checked every 15 minutes.
- **Someone looks at a product and does not buy**: their last product view is that many hours old, and they put nothing in the cart and ordered nothing since. At most once a day per person.
- **A date comes round each year**: a date in a contact field, written `YYYY-MM-DD` or `MM-DD` (a birthday, a renewal), or the day they signed up. Can start up to 30 days before. Dates are read in UTC.
- **A custom event happens**: an event your own app sends to the [API](api.md), such as "Started trial".

Only carts and views from the last 7 days count, so turning a flow on does not write to people about old carts.

Then add steps. They run from top to bottom:

- **Wait** minutes, hours or days.
- **Email**: written in the same editor as a campaign. It goes to each person when they reach the step.
- **SMS**, **WhatsApp**, **Notification**: see the next section. A person who did not agree to that channel skips the step and goes on.
- **Condition**: a filter, looked at when the person reaches it. People who match go on, the others leave the flow.
- **Split**: a filter that sends people who match down the **yes** branch and the others down the **no** branch. Each branch has its own steps; both then go on with the step after the split. Splits can sit inside branches, up to 3 deep.

An email in a flow can carry a discount code: see [Campaigns](campaigns.md#discount-codes). The code is made in your shop when you turn the flow on.

**Turn on** makes the flow live. A live flow cannot be changed: **Pause** it first. While paused, people wait where they are and go on when you turn it on again. What you should know:

- With the first four starts, a person goes through a flow once. With carts, browsing, dates and events, a person comes back in for each new cart, day, year or event, but is never in the same flow twice at once.
- People who were waiting in a flow before branches existed carry on from where they were.
- Someone who unsubscribes, bounces or reports spam gets no further email from it.
- Each step shows how many messages it sent. An email step opens its full report.
- The worker moves people along once a minute, so a step can be up to a minute late.
- Agents can build and change flows that are not live, branches and discount codes included, and can pause a live one. Only you turn a flow on.

---

[Back to the README](../README.md)
