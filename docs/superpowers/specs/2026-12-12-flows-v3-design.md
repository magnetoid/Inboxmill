# A3: flows v3

Third phase of the plan "advanced features after Klaviyo and Omnisend". Builds on the starts from A2.

## 1. New steps

| Step | What it does |
|---|---|
| `webhook` | Posts the person, and the order the flow is about, to one of the addresses in Settings → Webhooks. Signed, checked and tried again like every other webhook (`lib/events`). Event type `flow.step`. |
| `change` | Sets or empties a contact field, puts on or takes off a tag, or stops a topic. The value may hold personal fields. |
| `notify` | Emails one person of the team, with a link to the contact. At most 50 a day for each step. |
| `until` | Waits for something the person does (`order`, `click`, `event`), but never longer than the limit. Then they go on either way. |
| `clock` | Waits for a time of day, on chosen weekdays. |

- The address is named by id. The owner alone adds addresses, because they receive contact details. An agent may name one that exists, and sees only its host: the path of an address can be a secret.
- A topic can only be stopped. Starting one again would overrule the person's own no.
- A tag a flow puts on starts another flow at most once a day for each person, so two flows cannot keep each other going.
- `until` does not ask again and again: what the person does wakes them up (`wakeFlows` in `lib/flows/enter.ts`, called where orders, clicks and events are stored). Waiting starts when they reach the step.
- The time of day is in the time zone of the quiet hours.

## 2. Splits

A split now divides by one of three things: people matching a filter, chance, or **what started the flow** (`about`):

- `value`: the order or the cart is worth at least this much
- `product`: a product with these words in its name is in the order or cart, or is what the flow is about
- `property`: a property of the custom event is, contains, or is at least something

Only starts that know such a thing allow it (`aboutOf(trigger)`); turning the flow on is refused otherwise. The value of a cart is what its products cost, one of each: the site script does not say how many.

## 3. Rules of a flow (`flows.rules`)

- `only`: a filter. Looked at when the person comes in. Those who do not match get the status `skipped`: they are in no number, and it does not use up their one time.
- `about`: the same question as in a split, for the start ("orders over 100").
- `exit`: `ordered` (leaves with the first order placed after coming in) and `filter` (leaves at the next step once they match). An order takes people out at once, so they do not stand in the way of coming in again.
- `again`: `once`, `always`, or `days: N` (at most once in N days). Left out, the start decides as before: once for subscribing, a tag, a first order and win-back; each time for the others. Nobody is in a flow twice at once, orders apart.

## 4. Testing two ways

A split by chance may carry `test: { metric, people }`. Yes is A, no is B.

- `metric`: `opens` or `clicks` (people who opened or clicked an email of that branch), or `orders` (people who ordered after taking it).
- Looked at every 15 minutes. Counted are people who took their branch at least 3 days ago.
- The winner is picked when both branches have `people` such people and the difference is larger than luck explains 9 times out of 10, or both have four times as many. The higher one wins, a tie goes to A.
- From then on everyone new takes the winner's branch. Those already in the other one finish it.
- Kept in `flows.tests` by step id. Changing the share or the test starts it over, and so does a button.

## 5. Numbers on the canvas

`flow_passes (run_id, step_id, at, outcome)`: one row for each step a person passed. Also what keeps `notify` and `webhook` from happening twice after a crash. `flow_runs.waiting_at` names the step someone waits at, `waiting_for` what they wait for.

Each card shows how many went through and how many wait there now; email steps also opens, clicks, orders and sales; splits how many took each branch. Numbers start with this version. The number waiting opens the list of those people, where a person can be taken out of the flow.

## 6. Agents

`update_flow` takes the new steps, splits and `rules`. `list_flow_options`: team members, webhook addresses (host only), topics. `list_flow_people`: who waits where. The owner turns flows on, as before.

## 7. Checks when turning on

Besides what was there: a member who left, an address or topic that is gone, a `product`, `value` or `property` question the start cannot answer, a test whose branch has no email while opens or clicks decide.

## Migration 0041

Only adds: `flows.rules`, `flows.tests`, `flow_runs.waiting_at`, `flow_runs.waiting_for`, table `flow_passes`.
