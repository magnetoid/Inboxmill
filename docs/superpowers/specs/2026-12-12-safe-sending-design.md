# A1: safe sending and measuring

Goal: nothing goes out that harms the sender or cannot be measured. First phase of the plan "advanced features after Klaviyo and Omnisend".

## 1. Check before sending (`lib/campaigns/preflight.ts`)

`preflight(campaign)` returns a list of `{ id, level: "stop" | "look", text }`. Email only.

- **stop: no business name and address.** `brand.footer` is empty. `checkReady` refuses too, so the web, schedules, approvals and agents are all held by one rule. Turning on a flow with emails is held the same way. Flows that are already live, and campaigns already on their way, go on.
- An email made of pasted HTML has never carried the footer. It now gets it above the unsubscribe line, unless the HTML already has that text.
- look: no preview text; pictures without a description; an email over 102 KB (Gmail cuts it); no test sent yet; a new address (fewer than 1,000 emails ever sent) about to write to more than 200 people with no warm-up.
- look: links that do not work. Asked of each web address (at most 25, 5 at a time, 6 seconds each), only over public addresses (`lib/net/safe-post.ts`). Only 404, 410 and a name that cannot be found count as broken: many sites refuse programs, and that says nothing. Links with a personal field are not asked.

Shown in "Check before it goes" on the review step. Broken links are looked up after the rest, so the step opens at once. Agents get the same list from `check_campaign` (read).

## 2. Test sends are kept

Table `test_sends`: campaign, to, version (a/b or null), ok, error, created_at. Written by `sendTest` and `sendTextTest`. The review step shows the last five.

## 3. UTM tags

Setting `tracking`: `{ utm, source, medium, clickDays, openDays }`, defaults `true, "inboxmill", "email", 5, 0`.

- Tags are added when a click is passed on (`recordClick`), so the stored links, the click map and old emails stay as they are, and a change works at once.
- `utm_source`, `utm_medium`, `utm_campaign` (the campaign's name as a slug). A link that has any `utm_` of its own, or a signature (`sig`, `signature`, `token`, `X-Amz-…`), is left alone.
- Texts are left out: a longer link can double the price of an SMS. Short links come in phase A8 and will carry the tags.

## 4. Which email earned an order

- `orders.send_id` (which email) and `orders.credited_by` (`click` or `open`) are new; the migration fills them for orders credited before, with the old rule.
- `attribute()` takes the last click in the last `clickDays` (1 to 30). With `openDays` above 0 (0 to 5) and no click, the last open counts; automatic opens never do.
- The setting works for orders that come in after it changed. Old numbers do not move.
- The funnel uses `send_id`, so it no longer works the window out again.
- Revenue per flow (its emails together), per email step, and per form: orders by people who signed up through it, placed after that.

## 5. People who stopped reading

Setting `sunset`: `{ months: null | 3 | 6 | 9 | 12 }`, off by default; only the owner turns it on, and sees how many people it would touch first.

- `contacts.quiet_at`. Each night it is set for subscribed people who, in the last N months, got at least 5 emails and neither opened, clicked, ordered nor visited the site, and whose first email is older than N months.
- A quiet person stays subscribed, and flows still reach them (a win-back or goodbye flow must). **Campaigns leave them out**, unless the campaign's filter asks for them with the condition `quiet`.
- An open, a click, an order, a visit or signing up again clears it at once. Turning the rule off clears everyone.
- Not a suppression, as the plan first had it: that would need a new status, would stop flows too, and would be harder to undo.

## 6. Delivery report

`deliveryByProvider(days)`: Gmail, Outlook, Yahoo, Apple, others, by the domain of the address: sent, bounced, opened, clicked, reported as spam. Warnings from 100 emails up: spam reports above 0.1%, bounces above 2%, or opens less than half of the other providers' together (from 100 on both sides). On Reports, and to agents as `delivery_report`.

## 7. Compared with your own

A sent campaign shows "usually 31%" beside opened, clicked, bounced and unsubscribed: the average of the 10 campaigns sent before it. At least 3 are needed. Not for flow emails.

## Order of work

Tests first, in `tests/safe-sending.test.ts`; one browser test. One migration. Tests that send need a footer: `resetDb()` in the send tests gets one from a helper.
