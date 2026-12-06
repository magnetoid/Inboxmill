# Inboxmill website snippet: design

Date: 2026-12-06. Status: built on the builder's own calls; the owner was not available to answer, and a standing instruction said to keep going. Every call marked "builder's call" is cheap to change.

## Why

The owner asked for "js code implementation system for websites for popups and similar things" and added "that will be used for tracking too". A shop pastes one script tag into its site. The script shows signup forms designed in Inboxmill and records what visitors look at, so later steps (segments, flows) can use it.

## Goals

1. One script tag, served by the shop's own Inboxmill, no dependencies.
2. Forms designed in Inboxmill: popup, slide-in, bar, embedded. They collect an email address and optionally a first name.
3. A signup becomes a contact with consent recorded, the form's tags, and the form named as the source.
4. Visitor tracking: page views and product views, tied to an anonymous visitor, and joined to a contact when the visitor signs up or arrives from an email link.
5. The owner sees, per form, how often it was shown and how many signed up, and per contact, what they viewed.

## Non-goals

- A/B tests, games (spin to win), multi-step forms, a drag-and-drop designer.
- Custom events and cart or order tracking (order data comes with the shop connection, step 2).
- Filters on site activity (comes with segments, step 2).
- Agent (MCP) tools for forms.

## Anti-goals

- The script breaking or slowing the shop's page: it loads async, catches its own errors, and styles live in a shadow root.
- Tracking a visitor who has not agreed, where the shop needs agreement.
- A stranger subscribing someone else's address to real mail without that person confirming.
- The public endpoints being usable to read contacts or to fill the database without limit.

## Approaches considered

1. **Script served by the app, forms fetched as JSON, rendered by the script in a shadow root (chosen).** Forms change in Inboxmill without touching the site.
2. **Forms in iframes.** Strong isolation, but poor on mobile, hard to size, and blocked more often.
3. **A generated script per form.** Simple, but every new form means editing the site.

## How it works

### Data

- `forms`: name, kind (popup, slide_in, bar, embedded), status (draft, live, paused), content (heading, text, button label, success message, ask for first name, colours), trigger (after N seconds, after scrolling N percent, on leaving; page pattern; days before showing again), tags to add, confirm by email (yes or no).
- `visitors`: id (random, kept in a first-party cookie for a year), contact (once known), first and last seen.
- `site_events`: visitor, contact, kind (page_view, product_view, form_view, form_submit), page address and title, product (id, name, price, image, address), form, time. Kept 180 days (builder's call).
- `contacts.status` gets a new value `pending`: signed up, not yet confirmed. Pending people get no campaigns.

### Public addresses (no sign-in; all allow any origin)

- `GET /s.js`: the script.
- `GET /api/site/forms`: the live forms.
- `POST /api/site/events`: one event.
- `POST /api/site/subscribe`: a signup.
- `GET /c/<token>`: the confirm link from the confirmation email.

Limits (builder's call): per IP address, 120 events and 10 signups a minute, in memory. Bodies over 10 KB are refused. A hidden field catches simple bots.

### Signup

- **Confirm by email is a switch on each form, on by default (builder's call).** With it on, a new person becomes `pending` and gets one email with a confirm link; clicking it subscribes them. A form with the switch on cannot go live while no mail provider is connected.
- With it off, a new person is subscribed at once.
- Someone already subscribed: tags are added, nothing else changes.
- Someone unsubscribed: with confirm on, they get the confirm email and confirming re-subscribes them, since that is the person's own act. With it off, nothing changes (anyone can type someone else's address). Bounced and complained addresses are never changed.
- The answer to the browser is the same in every case, so the form cannot be used to learn who is a contact.
- Source is stored as `Form: <name>`.

### Tracking and consent

- **By default the script sets no cookie and sends no events until the page calls `inboxmill.push(["consent", true])` (builder's call).** A shop that needs no banner adds `data-consent="granted"` to the script tag. Forms are shown either way.
- Page view on load. Product view when the page has schema.org Product data (JSON-LD), or when the page calls `inboxmill.push(["product", {...}])`.
- A visitor is joined to a contact when they submit a form, or arrive through a tracked email link: links to a site where the script has been seen get `_im=<signed token>` added; the script sends it back and removes it from the address bar.
- Events for a visitor made before they were known are attached to the contact at that moment.

### Screens

- Forms list (real, replaces the preview): name, kind, status, shown, signups, rate.
- Form editor: settings on the left, live preview on the right; Go live / Pause.
- "Add to your site" dialog: the script tag, the embed tag for embedded forms, and whether the script has been seen on a site.
- Contact page: recent site activity.

## Testing

- Database tests for signup rules (new, subscribed, unsubscribed, bounced, confirm on and off), confirm tokens, event recording and joining, limits, and that answers do not reveal who is a contact.
- A browser test: a test page loads the script from the app; the popup appears, a visitor signs up, the confirmation email arrives, the link confirms, and the page view shows on the contact.

## Left to the builder

File layout, wording, the look of the forms within the fields above.
