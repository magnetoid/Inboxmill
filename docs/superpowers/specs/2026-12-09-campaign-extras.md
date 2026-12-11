# P5 Campaign extras

Builds on the three-step campaign editor (Setup, Design, Review and send).

## 1. Test to any address
- On Review, "Send a test" goes to an address the owner types (prefilled with their own).
- Up to 5 addresses, comma separated. Each is checked. Nothing is written to the database.
- An SMS or WhatsApp campaign sends its test to a phone number instead.

## 2. CSV export
- `GET /audience/export` (owner only), streamed in batches of 1,000, so a large list never sits in memory.
- Optional `?filter=<saved filter id>`.
- Columns: email, first_name, last_name, status, phone, sms_consent, whatsapp_consent, tags, created_at, then one column per custom field.
- A cell that starts with = + - @ or a tab is prefixed with ' so spreadsheet programs do not run it as a formula.
- Buttons: "Export CSV" on Audience, and on each saved filter.

## 3. Preference centre (topics)
- Tables `topics` (name, description, position) and `topic_optouts` (contact, topic).
- Opt-out model: everyone subscribed gets every topic until they say no, so no data has to move.
- A campaign may have one topic. People who opted out of it are not sent that campaign.
- The unsubscribe page becomes a preference page when topics exist: tick the topics you want, or unsubscribe from everything. One-click unsubscribe (the mail header) still unsubscribes from everything.
- The owner manages topics in Audience → Topics (dialogs). A topic in use by a draft or scheduled campaign can still be deleted; the campaign then has no topic.

## 4. A/B test on the subject
- Optional, on Setup: a second subject (and preview text).
- The test group is 10–50% of recipients (default 20), split evenly between A and B. The rest wait 1–48 hours (default 4).
- The winner is chosen by opens or by clicks (default opens; clicks is safer where Apple Mail Privacy inflates opens). A tie goes to A.
- The rest get the winner's subject. The report shows both versions and the winner.
- Needs at least 20 recipients.
- Only the subject and preview text vary. Content variants are left for later.

## 5. SMS and WhatsApp campaigns
- `campaigns.channel` is email (the default), sms or whatsapp; `campaigns.text` holds the message.
- Recipients: the filter, plus a phone number, consent for that channel, and a status that is not complained or pending.
- Sending uses the same sends table and the same claim/handing safety: `sends.phone` holds the number.
- Quiet hours hold messages until morning in the owner's time zone. Rate: 1 message a second (a Twilio long code's limit).
- A STOP reply (Twilio 21610) takes the person's consent back.
- Agents can prepare these campaigns, but sending still needs the owner's approval, as for email.
- Push campaigns are left for later.
