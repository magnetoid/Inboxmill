# P14: languages

Inboxmill speaks English, Serbian (Latin script) and German, everywhere at once: the app the team uses and every page, popup and email footer a shop's customers see.

## Decisions

- **Two languages per workspace.**
  - Each person picks the language of the app for themselves (Settings → Language). Until they do, the browser's language decides, and English stands in for anything else.
  - Each workspace has a customer language, set by the owner or an admin. It is used for what the shop's customers see: the preference and unsubscribe page, the signup confirmation, the popup's built-in words (buttons, errors, "Your spin:"), the email footer, and prices and dates in emails. Texts the owner wrote themselves (subjects, form headings) are never translated.
- **What stays English:** agents (MCP), the REST API and webhooks, log lines, and anything a developer reads. Janus answers in whatever language it is written to.
- **English is the source.** The English sentence is the key, as in gettext: `t("Add a subject line.")`. A missing translation shows the English, never a key. Catalogs live in `messages/<locale>/<area>.json`, one file per area of the app.
- **ICU messages** (`intl-messageformat`) for numbers in sentences and plurals, because Serbian has three plural forms (one, few, other) and German two: `t("{n, plural, one {# person} other {# people}}", { n })`.
- **Tone.**
  - The app: informal, as the English is (Serbian "ti", German "du").
  - Customer pages: formal (Serbian "Vi", German "Sie"), since that suits any shop.
- **Formats** (`lib/format.ts`) follow the language: `en` keeps today's `en-IE` formats, `sr` uses `sr-Latn-RS` and `de` uses `de-DE`.

## How text gets translated

- Server components, actions and lib code in a request: `const t = await getT()` (`lib/i18n/server.ts`).
- Client components: `const t = useT()` (`components/i18n.tsx`), under the provider in the root layout.
- Words for customers: `await customerT()`. It works in the worker too.
- Text defined away from where it is shown (constants, reasons saved in the database, errors returned by lib functions) is marked with `m("…")` where it is written, and shown with `t(text)`. A lookup of text that is already translated, or has no entry, returns it unchanged.
- Sentences with links or bold parts: `t.rich("Read <a>the guide</a>.", { a: (c) => <a href=…>{c}</a> })`.

## Checks

`scripts/check-i18n.ts`, also run as a unit test, fails when:

- a `t()`, `t.rich()` or `m()` text has no Serbian or German entry;
- a catalog entry belongs to no text in the code;
- a translation does not parse, or its placeholders and tags differ from the English;
- a Serbian plural lacks `few`;
- JSX holds bare English words, or a `placeholder`, `title`, `aria-label` or `alt` attribute holds a bare English string;
- `en-IE` appears outside `lib/format.ts`.

## Data

- `user.locale` (text, nullable), in the control database where accounts live.
- Settings key `languages`: `{ customer: "en" | "sr" | "de" }`.
