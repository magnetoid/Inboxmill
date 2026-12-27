# Campaigns

Campaigns → **New campaign**. Give it a name and choose **Email**, or **SMS** or **WhatsApp** once [text messages are connected](channels.md) with a sender number for that channel. Then go through three steps. The buttons at the top move between them in any order, and everything saves as you type.

1. **Setup:** who gets it. For an email, also the subject and preview text, and an optional A/B test.
2. **Design** (email) or **Message** (SMS and WhatsApp): the email in the block editor or your own HTML, or the text of the message.
3. **Review and send:** a preview, a checklist with a **Change** link back to each step, a test send, then **Send now** or **Schedule**.

## The block editor

**Templates** shows eight designs to start from, and your own, each with a small picture of it in your brand's look.

The panel beside the email has the settings of the block you chose, the list of **Blocks**, and the **Look** of the whole email.

- **Add a block:** drag it from the list, or click it. A click puts it after the chosen block, or at the end. Between two blocks, the **+** opens the same list at that place.
- **Ready sections,** such as a picture beside text or event details, put in several blocks at once. After that they are blocks like any other.
- **Pictures:** drop one from your computer on the email, where you want it or on an empty picture. Click an empty picture to choose from your library. A picture left empty is not sent, and **Review and send** tells you about it.
- **Sizes:** headings and buttons come in three, a button can fill the width, and one of two columns can be wider.
- **Keys,** with a block chosen: **Delete** removes it, **Cmd** or **Ctrl** with **D** copies it, **Alt** with the up or down arrow moves it, also into and out of columns. While you write in a block, press **Escape** first.

Some blocks do more than show words:

- **Saved blocks.** Choose a block and press **Save this block**. It is then under **Saved blocks** in every email. Change a copy and press **Save to all drafts**: every draft and template that shows the old version gets the new one. A copy you changed in one email stays as it is, and so does everything sent, scheduled or waiting for approval.
- **Ask for a review** and **Reviews.** Five stars under each product of their order, and published reviews you choose. → [Product reviews](reviews.md)
- **Countdown.** Counts to a date, to a number of hours after each person's email goes out, or to the end of their discount code. The picture is drawn when the email is opened. Some mail apps keep a picture and show an older time; with pictures off, people read when it ends.
- **Discount code.** The code from **Setup** in a box, with when it ends.
- **Blog posts.** Give the address of your blog. A draft shows the newest posts. When you send, schedule or an agent asks to send, the posts of that moment are kept, so what you saw is what goes out. A flow's email shows the newest posts of the day, and goes out without them when the blog does not answer.
- **Products for each person.** The kinds that pick for you (picks, best sellers, new ones, what they looked at) can keep to one category, a price range, or what went down in price.

A personal field such as `{{first_name|there}}` shows as a label, **First name**. Click it to choose what to write for someone without one.

On **Setup**, **Suggest with Janus** gives up to five subjects with a preview text, from the words of the email. Janus has to be [connected](janus.md).

**Preview** can show the email dark, about as mail apps that turn emails dark do it, and says how big it is: Gmail cuts emails off at 102 KB.

## A draft for each new blog post

Settings → **New blog posts** → **Set up**. Once an hour Inboxmill looks at your blog, and each new post becomes a draft campaign, in the template you choose. It never sends one: you read it and send it yourself.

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
- Everyone gets the same code, and each customer can use it once.
- Tick **A code of their own for each person** to give everyone a different one. Each is made in the shop as that person's email goes out, works a single time, and its days start then. `{{coupon_expires}}` shows when it ends. Sending takes a little longer, since the shop is asked once for each person, and the codes stay in your shop. If the shop stops answering, the campaign pauses and says why.
- WooCommerce and Shopify only for now. Shopify needs the app's `write_discounts` access scope.
- Once made, a shared code does not change. Copy the campaign to use another one.
- An email that shows `{{coupon}}` without a code set is not sent.

## Export contacts

**Ask a question.** The **Question** block asks something people answer with one click: 0 to 10, one to five stars, or words of your own. The page that opens thanks them and asks for a few words. A mail scanner that opens the links answers nothing. The campaign's report shows how often each answer was given, the score and what people wrote. Give the block a name under "Kept on the contact as" to use the answer in filters, as the field `survey_<name>`.

Audience → **Export CSV** downloads every contact. On **Saved filters**, **Export** downloads the contacts that filter keeps (whatever their status). The file has email, name, status, phone, SMS and WhatsApp consent, tags, date added and one column per custom field. Cells that start like a spreadsheet formula get a leading `'`, so opening the file never runs anything.

---

[Back to the README](../README.md)
