# Predictions and Copilot: design

> **Changed by the owner on 2026-12-07:** "Janus should be the brain of the app, integrated inside as a chat experience; it can control the whole app, the code and the database." Everything below about Copilot (a chat on the owner's Anthropic key with a tool loop inside the app) is replaced: the chat talks to the owner's Janus over Janus's own API (`/v1/chat/completions`, session header `X-Janus-Session-Id`), and Janus works in the app through the existing door `/api/mcp`. Built so far: `lib/janus/`, `/janus`, `/api/janus/chat`, Settings → Janus. Not decided yet, and so not built: whether Janus may send without the owner's approval, and how Janus gets at the code and the database. Predictions and Reports are unchanged.


Date: 2026-12-06. Status: built without the owner's approval (the owner asked for the app to be finished according to the plan and did not answer open questions). Every decision below is the builder's call and is listed for the owner at the end of the work.

## Why

Step 4 of the agreed build order. The preview screens promise two things a shop owner gets from Klaviyo and Omnisend: numbers about what each customer will probably do next, and an assistant that does the work in the app when asked in plain words.

## Goals

1. **Predictions** for every contact who has bought: when they will probably order next, how likely they are to be lost, and what they will probably spend in the next 12 months.
2. The owner can see them on the contact's page and **filter on them**, so a campaign or a flow condition can use them.
3. **Copilot**: a chat screen where the owner asks in plain words and an AI model answers from the shop's real data and prepares work (filters, draft campaigns) with the same tools an outside agent has.
4. **Reports** shows real numbers instead of the made-up preview.

## Non-goals

- Machine-learned models. The predictions are plain arithmetic on the order history, explained on screen.
- Predictions for people who never bought.
- Copilot sending anything, changing settings, or editing flows.
- A model run by Inboxmill. The owner brings their own Anthropic API key.
- Streaming answers word by word.
- Flow triggers on predictions (a flow can still use a prediction in a Condition step).

## Anti-goals

- A number shown as a prediction that is really a guess from too little data, without saying so.
- Copilot reaching real people: it has no tool that sends, and a send it asks for waits for the owner's approval like any agent's.
- The owner's API key readable from the screen or the database.
- Customer data sent to the AI provider without the owner having been told, in the dialog where the key is entered.

## Approaches considered

Predictions:

1. **Arithmetic on each person's own order gaps, with the shop's typical gap as a fallback (chosen).** Easy to explain, needs no training, works from the first orders. Trade-off: rough for people with one order.
2. A statistical model (BG/NBD and gamma-gamma). Better with much data, but hard to explain and to test, and poor with the small order counts most self-hosted shops have.
3. Asking the AI model. Costs money per contact, not repeatable, and sends every customer's history away.

Copilot:

1. **A chat that runs the existing agent tools inside the app, using the owner's Anthropic key (chosen).** One set of tools and rules for outside agents and Copilot; nothing new to secure.
2. Telling the owner to connect an outside agent through MCP only. Already possible; gives no screen in the app.
3. A fixed set of canned questions without a model. Not what "Copilot" promises.

## Predictions

Computed by the worker once a night and after each shop update that changed orders (at most every 15 minutes), for every contact with at least one counted order (processing or completed, in the shop's currency).

- **Typical gap for the shop**: the median number of days between consecutive counted orders of the same contact, over all contacts with two or more orders. If fewer than 5 such gaps exist: 60 days.
- **A person's gap**: with 2 or more orders, the average gap between their orders, pulled toward the shop's typical gap when they have few orders: `(sum of their gaps + typical gap) / (number of their gaps + 1)`. With one order: the shop's typical gap. Never less than 1 day.
- **Next order**: last order + the person's gap. If that date has passed, it is shown as "overdue since".
- **Risk of losing them**, from `days since last order / person's gap`: under 1.5 low, 1.5 to under 3 medium, 3 or more high.
- **Expected spend, next 12 months**: `average order value × (365 / person's gap) × chance they come back`, where the chance is 0.9 for low risk, 0.5 for medium, 0.15 for high; for someone with one order it is further multiplied by the shop's repeat rate (share of buyers with 2 or more orders, at least 0.1).
- **How sure**: "from N orders". With one order the screen says the numbers come from the shop's typical customer.

Stored in a table `predictions` (one row per contact). Removed for contacts who no longer have a counted order.

Where they show:

- The contact's page: a "What we expect" panel.
- Filter conditions: **risk of losing them** is low, medium or high; **next order expected** within N days (overdue included); **expected spend** at least X.
- Agents: `get_contact` includes the prediction.
- Home: the count of customers at high risk, with a link to that filter.

## Reports

The Reports page shows, for the last 30 or 90 days (a switch): emails sent, opened, clicked; unsubscribes; orders and sales credited to campaigns and flows (the existing 5-day click rule); new subscribers; a per-day chart of sends; the top campaigns and flow emails by sales; SMS, WhatsApp and notifications sent. All from existing tables.

## Copilot

- Settings → **Copilot**: a dialog for the Anthropic API key. It says, before saving, that questions and the data the tools return (contacts' names and addresses included) are sent to Anthropic. The key is stored encrypted and never shown again. "Remove key" forgets it.
- The Copilot screen: a conversation. The owner types; the model answers. Under each answer the screen lists what Copilot did ("Looked up campaigns", "Saved filter: December buyers"), from the same activity record agents have.
- The model gets the app's agent tools: all read tools, and the prepare tools that write drafts and filters and ask for a send. Not offered to Copilot: adding or changing contacts, unsubscribing, tags, pausing, cancelling, test sends. Copilot is for analysis and drafting; changing people stays with the owner.
- A send Copilot asks for waits under Campaigns → Waiting for approval, exactly like an outside agent's.
- Copilot acts as a built-in agent key named "Copilot" (created on first use, cannot be used from outside: its secret is never issued), so its actions are in Settings → Agent access → Activity.
- One conversation at a time, kept in the database so it survives a reload. "New conversation" clears it. At most 40 messages are sent to the model; older ones are dropped from what the model sees.
- At most 12 tool rounds per question. Then Copilot says what it did so far.
- Model: the newest Claude model by default; the dialog lets the owner type another model name.
- Errors are told plainly: no key, key refused, the provider is busy, the monthly limit of the owner's account.

## Data

- `predictions`: contact id (primary key), orders, average order (cents), gap days, last order at, next order at, risk, expected spend (cents), computed at.
- `settings` key `copilot`: encrypted API key, model.
- `copilot_messages`: id, role (user or assistant), text, actions (list of short strings), created at.
- `agent_keys`: a flag for the built-in Copilot key.

## Testing

- Predictions: fixed order histories with known answers (one order, regular buyer, overdue buyer, refunded orders ignored, other currency ignored, shop with too little data), the filter conditions, removal when orders go.
- Reports: numbers from seeded sends, events and orders.
- Copilot: a fake Anthropic server that scripts tool calls. Checks that tools run and are recorded, that excluded tools are not offered, that a send request waits for approval, that the key is stored encrypted and never returned, that a refused key and a missing key give plain errors, that the round limit holds.
- The browser run gets a leg: predictions on a contact's page after the shop is connected; Copilot with the fake server.

## Left to the builder

File layout, wording, layout of the three screens, the exact request shape for the model.
