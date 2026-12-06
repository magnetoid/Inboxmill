# Flows and more channels: design

Date: 2026-12-06. Status: built on the builder's own calls; the owner has not approved this design. Every call is marked "builder's call".

## Why

Step 3 of the build order. Campaigns go out when the owner presses Send. Flows go out by themselves when something happens: someone subscribes, gets a tag, places an order, or has not ordered for a while. The owner also wants to reach people by SMS, WhatsApp and push, not only email.

## Goals

1. The owner builds a flow: one trigger, then steps in a row (wait, email, SMS, WhatsApp, push, "continue only if").
2. A live flow moves each person through its steps by itself, survives a restart, and never sends the same message to the same person twice.
3. SMS and WhatsApp go out through the owner's own Twilio account. Push goes to browsers that said yes on the shop's site.
4. Each channel has its own consent. Nobody gets an SMS, a WhatsApp message or a push without having agreed to that channel.
5. The owner sees how many people entered, are waiting, and finished, and each email step has the same report a campaign has.

## Non-goals

- Branches (yes/no paths). A "continue only if" step ends the flow for people who do not match. (builder's call)
- Abandoned cart and abandoned checkout. WooCommerce does not report carts through its REST API; that needs a shop plugin. (builder's call)
- SMS, WhatsApp or push campaigns to a whole audience at once. In this step these channels exist as flow steps and as a test message. (builder's call)
- Reading replies, two-way conversations, WhatsApp templates management.
- Native mobile app push.
- Agents (MCP) creating or changing flows. Agents can read them. A live flow sends without the owner pressing anything, so letting an agent edit one would break "the owner approves each send". (builder's call)

## Anti-goals

- A flow email, SMS or push reaching someone who unsubscribed from that channel.
- An agent changing the content of a live flow's email.
- One person getting the same flow message twice because of a restart or a retry.

## Builder's calls

- **A person goes through a flow once.** Placing a second order does not start the post-purchase flow again. Cost: no "every order" flows yet.
- **Flow emails are campaigns that belong to a flow.** They use the same editor, the same sending engine (crash safety, retries, tracking, unsubscribe) and the same report. They do not show in the campaign list.
- **To change a live flow, pause it.** While live, its steps and emails are locked. People already waiting stay where they are and go on when it is live again.
- **Import does not start flows.** A CSV of 50,000 people must not send 50,000 welcome emails by accident. Website signups, contacts added by hand or by an agent, and confirmations do.
- **Twilio** for SMS and WhatsApp: one account, called over its REST API, no SDK. STOP replies are handled by Twilio itself and reported back to Inboxmill through a webhook, which marks the person as not agreed.
- **Phone and consent** live on the contact: a phone number, and one yes/no each for SMS and WhatsApp with the time it was given. They can be set on the contact's page, by CSV import columns, and by an agent that states consent.
- **Push** is web push: the shop's site asks the visitor (a small prompt from the script, never the browser's own prompt without a click), the owner places one small service worker file on the shop's site, and Inboxmill sends with its own VAPID keys.
- **Quiet hours:** SMS, WhatsApp and push are not sent between 21:00 and 08:00 in the owner's time zone (a setting, UTC by default); they wait until 08:00. Email goes any time.
- **Win-back trigger** ("has not ordered for N days") looks once a day for people whose last counted order is exactly that old or older and who never entered this flow.

## How it works

### Flows
- `flows`: name, state (draft, live, paused), trigger, steps.
- Triggers: `subscribed`, `tag_added` (a tag), `order_placed`, `no_order` (days).
- Steps: `wait` (minutes, hours or days), `email` (a campaign that belongs to the flow), `sms` (text), `whatsapp` (text), `push` (title, text, link), `check` (a filter: continue only if the person matches now).
- `flow_runs`: one row per person per flow: which step is next, when, and whether they are waiting, done, or left (with why).
- The worker's minute round moves every run whose time has come. A message step checks consent for that channel at that moment; without it the step is skipped and the person goes on.
- Email steps add one row to the flow email's sends and let the campaign engine send it.
- Texts in SMS, WhatsApp and push can use the same personal fields as email (`{{first_name|there}}`).

### Channels
- Settings → **Text messages**: Twilio account SID, auth token (encrypted), SMS sender number, WhatsApp sender number, with a test message to a number the owner types.
- Settings → **Push**: shows the service worker file to place on the shop, and how many browsers agreed.
- `messages`: every SMS, WhatsApp and push that was tried: who, which flow step, state, error. Unique per run and step, written before the provider is called.

### Screens
- Flows becomes real: a list (name, trigger, state, people in it, finished) and an editor with the trigger and the steps in a column, add, remove and reorder; "Go live" and "Pause".
- Contact page: phone, SMS and WhatsApp consent, and the flows the person is or was in.

### MCP
Read tools `list_flows`, `get_flow`. No tools that change flows. Agents cannot edit or ask to send a campaign that belongs to a flow. `add_contact` and `update_contact` can set a phone number; channel consent can be set only together with stating it, the same way as email consent.

## Testing
Database tests with a fake clock for the engine (enter once, wait, check, consent at send time, pause and resume, a restart in the middle), a fake Twilio server, push with a fake push service, and a browser run: build a welcome flow, sign up on the shop page, get the flow email.
