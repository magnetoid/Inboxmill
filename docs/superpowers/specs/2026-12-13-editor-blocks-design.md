# A6: advanced blocks in the email editor

Phase A6 of the plan "advanced features like Klaviyo and Omnisend", approved by the owner.

## What stays true

- What the owner approved or scheduled does not change by itself. An agent never changes content that goes out without a new yes.
- Every block is still checked by `lib/email/blocks.ts`. Old emails read and render exactly as before.
- Codes are made in the shop only for emails the owner started.

## 1. Saved blocks

Table `saved_blocks` (id, name, block jsonb, created_at, updated_at).

A block in an email is always a complete block. One that came from a saved block also carries `saved: <uuid>`. So rendering, links, checks and
approval need no change, and an email that is approved, scheduled, sending or sent keeps its copy.

- **Same or different.** A copy is compared with the saved block without ids and without the mark (`sameBlock`). The editor shows "Saved block: name",
  and, when the copy was changed here, offers "Save to all drafts" and "Take the saved one". "Unlink" makes it an ordinary block.
- **Save to all drafts** (`changeSavedBlock`): stores the new content, then puts it in every draft campaign, every draft flow email, version B and every
  template, but only where the copy still equals the *old* saved content. A copy someone changed on purpose stays. One transaction, rows locked.
- Deleting a saved block leaves the copies in emails as ordinary blocks.
- A columns block can be saved; marks inside it are dropped. Columns cannot be put inside columns.
- Agents can list saved blocks, create one, and use one (`{"type":"saved","saved":"<id>"}` becomes a copy). They cannot change or delete one: a paused
  flow's email is a draft too, and flow emails are the owner's alone.

## 2. Countdown

Block `countdown`: `ends` is `date` (with `at`), `hours` (with `hours`, 1 to 720, from the moment the person's email is made) or `coupon` (when the
person's own code ends).

- The picture is `/t/d/<token>`, an animated GIF drawn when the email is opened: 60 pictures, one a second, played once. After the end: zeros, one picture.
- The token is signed and holds the end time, colours and the language of the four words. Nothing about the person. No image is drawn for a token we did not sign.
- `hours` and `coupon` are made into a date per person in `blocksFor`, like products. `coupon` without a personal code is left out.
- Digits and words come from a bitmap atlas in the repository (`lib/countdown/glyphs.ts`, made by a script). No font is loaded on the server.
- The `alt` text says the end date in the customer language and the shop's time zone, for people who see no pictures.
- Honest help text: some programs show only the first picture, and some keep the picture they loaded first.

## 3. A code of one's own

`CouponSettings` gets `each?: true`. Without it everything is as it was.

- Table `coupon_codes` (campaign_id, contact_id, entry_key, code, expires_at, made_at). Unique per campaign, person and occasion.
- The row is written first, then the code is made in the shop, then `made_at` is set. After a crash the same code is tried again; "already exists" from
  the shop then means it is made.
- Made in the sending loop, right before that person's email, so the time it is valid starts when they get it. Valid `days`, in flows too.
- A shop error makes the send fail like any other failure: tried again later, and ten in a row pause the campaign with the shop's own words.
- Starting still refuses when there is no shop, or one that cannot make codes.
- `{{coupon_expires}}` is the last day, in the customer language. Works for shared codes as well; empty for one without an end.
- Block `coupon`: a dashed box with the code and "Valid until …". The line is left out when there is no end.

## 4. Blog posts

Block `posts`: `feed` (address), `max` 1 to 6, `pictures`, `label`.

- `lib/net/safe-post.ts` gets `getText`: same address checks as webhooks at every hop, at most 4 redirects, 10 seconds, 2 MB.
- `lib/email/feed.ts` reads RSS 2.0, RDF and Atom with `htmlparser2` (already used by `sanitize-html`). Titles and summaries become plain text; only http(s) links and pictures pass.
- **Drafts** show the newest posts. **When a campaign is sent, scheduled or asked to be approved, its posts are kept** in `campaigns.posts`, so what was
  seen is what goes out. Back to draft: newest again. A feed that cannot be read stops the start with a clear message.
- **Flow emails** show the newest at the time of sending, read at most every 15 minutes. A feed that cannot be read leaves the block out.
- **A draft for each new post**: one setting (`posts_to_drafts`: feed, template, on). Checked every hour. The first look only remembers what is there. A new
  post becomes one draft campaign, never sent by itself.

## 5. Which products

`products` blocks with the sources for_you, viewed, best_sellers and newest get `only`: `category`, `min`, `max` (in the shop's currency) and `sale`.
Sold-out products never show, as before.

## 6. Help with writing and checking

- "Suggest with Janus" beside the subject: five pairs of subject and preview text, from the words of the email. Clicking one fills both. Nothing is saved by Janus.
- Preview: light or dark (an approximation, and it says so), and the size against Gmail's 102 KB. The check before sending now counts tracking links and the footer too.
- `{{first_name|there}}` is a chip, "First name", in text blocks, and in headings and buttons while they are not being edited. What is stored does not change.

## Agents

`list_saved_blocks` (read), `prepare_saved_block` (draft); the block shapes in `prepare_campaign` get countdown, coupon, posts, saved and `only`.
API: `GET` and `POST /saved-blocks`.

## Migration 0043

`saved_blocks`, `coupon_codes`, `campaigns.posts`, `campaigns.coupon_expires_at`. Only adds.

## Tests

`tests/editor-blocks.test.ts` (saved blocks, posts, product filters, coupon), `tests/countdown.test.ts`, `tests/feed.test.ts`, MCP and API tests, and one browser test.
