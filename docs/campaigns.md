# Campaigns

Campaigns → **New campaign**. Give it a name and choose **Email**, **SMS** or **WhatsApp**. Then go through three steps. The buttons at the top move between them in any order, and everything saves as you type.

1. **Setup:** who gets it. For an email, also the subject and preview text, and an optional A/B test.
2. **Design** (email) or **Message** (SMS and WhatsApp): the email in the block editor or your own HTML, or the text of the message.
3. **Review and send:** a preview, a checklist with a **Change** link back to each step, a test send, then **Send now** or **Schedule**.

## Test sends

On **Review and send**, type where the test goes: up to 5 email addresses separated by commas (your own is filled in), or one phone number for a text. Tests use the sample name Alex and are not counted in the report.

## Topics and the preference page

Audience → **Topics** → **New topic**, for example "Offers" or "Recipes". Then choose a topic on a campaign's **Setup** step.

- Everyone subscribed gets every topic until they say no to one. A campaign about a topic skips the people who said no to it.
- When you have topics, the unsubscribe link at the bottom of each email opens a page where the reader ticks what they want to keep. **Unsubscribe from everything** is still there, and the one-click unsubscribe that mail apps show still unsubscribes from everything.
- Removing a topic does not stop campaigns about it: they go to the whole audience.

## A/B test of the subject line

On **Setup**, tick **A/B test the subject line** and write subject B (and, if you like, preview text B).

- **Test group:** 10–50% of the people, half get A and half get B, chosen at random.
- **Wait:** 1–48 hours. Then everyone else gets the version that won.
- **Winner has more:** opens or clicks, counted as a share of each half. A tie goes to A. Apple Mail opens many emails by itself, which makes opens look better than they are. Clicks are the surer measure once your list is large enough to get some.
- A test needs at least 20 people. The report shows A and B side by side and marks the winner.

## SMS and WhatsApp campaigns

These go through your Twilio account (Settings → **Text messages and notifications**; see [Channels](channels.md)).

- They go only to people with a phone number who agreed to that channel, and never to someone who marked an email as spam or has not confirmed their signup. Unsubscribing from email does not take back consent to texts.
- Consent is checked again for each person as the message goes out, so someone who replies STOP or withdraws meanwhile is skipped. A STOP reply takes their consent back.
- Texts are held between 21:00 and 08:00 in your customers' time zone, and go out one a second.
- An SMS is billed per part: 160 characters (70 with emoji or other special characters), longer messages in parts of 153 (or 67). The message box counts the parts for you. Say who you are, and how to stop: for example "Reply STOP to opt out".

## Discount codes

Setup → **Add a discount code**: a percentage or a fixed amount off the whole order, valid for 1 to 90 days. Put `{{coupon}}` in the subject, text or a block where the code should show. Tests and previews show `SAMPLE-CODE`.

- The code is made in your connected shop when you send or schedule the campaign, or when you approve an agent's request: not before. For a flow email it is made when you turn the flow on, and has no end date: the flow keeps sending it for months, and each customer can still use it once. If the shop refuses, nothing is sent and you see the shop's reason.
- Everyone gets the same code, and each customer can use it once. A code per person would mean one shop call for each recipient, and hundreds of codes left in the shop.
- WooCommerce and Shopify only for now. Shopify needs the app's `write_discounts` access scope.
- Once made, the code does not change. Copy the campaign to use another one.
- An email that shows `{{coupon}}` without a code set is not sent.

## Export contacts

Audience → **Export CSV** downloads every contact. On **Saved filters**, **Export** downloads the contacts that filter keeps (whatever their status). The file has email, name, status, phone, SMS and WhatsApp consent, tags, date added and one column per custom field. Cells that start like a spreadsheet formula get a leading `'`, so opening the file never runs anything.

---

[Back to the README](../README.md)
