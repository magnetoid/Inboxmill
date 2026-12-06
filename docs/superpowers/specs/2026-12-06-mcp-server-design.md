# Inboxmill MCP server: design

Date: 2026-12-06. Status: waiting for the owner's approval.

## Why

The owner wants an AI agent (Claude, Janus, any MCP client) to work in Inboxmill the way the owner does in the screens: look up contacts, build filters, write campaigns, read reports. The owner decided this comes before the shop connection (step 2 of the build order).

The owner decided one rule: **an agent never sends to real people by itself. The owner approves each send.**

## Goals

1. An agent with an access key can connect to Inboxmill over HTTPS with any MCP client.
2. The agent can read and prepare everything: contacts, tags, saved filters, campaigns, reports.
3. The agent can ask for a send. The campaign then waits in the app until the owner approves or declines it.
4. The owner creates and revokes keys in Settings, and can see what each key did.

## Non-goals

- Agents sending without approval, also not behind a setting. May come later.
- Deleting contacts, campaigns or filters through MCP. The owner deletes in the screens.
- CSV import through MCP. Contacts are added one at a time.
- Changing the mail provider, keys or any other setting through MCP.
- OAuth sign-in for MCP clients. Keys only.
- A chat screen inside Inboxmill (that is Copilot, step 4).

## Anti-goals

- A campaign reaching real people without the owner having seen exactly that content and that audience.
- A key that can be read back from the database or the screen after it was created.
- A way for an agent to add people who did not agree to get email without saying so.

## Constraints

- Same app, same database, same single owner. No new process to run.
- Tools call the existing functions in `lib/` (the same ones the screens use), so rules such as "a complaint is final" and "suppressed people are never emailed" hold for agents too.
- Public repo: no secrets, `@example.com` in tests.
- Settings are edited in modal dialogs (owner's standing preference).

## Approaches considered

1. **MCP endpoint inside the app at `/api/mcp` (chosen).** Streamable HTTP, stateless, one request in and one answer out. Nothing extra to deploy; works for agents running anywhere that can reach the app. Trade-off: the endpoint is public, so it must be strict about keys and must be rate limited.
2. **A separate local program (stdio) the agent starts.** Simple to secure, but only works on the machine that has database access, so it is useless for hosted agents such as Janus or Claude on the web.
3. **A REST API first, MCP as a thin wrapper.** Gives two doors at once, but doubles the surface to design and test now. A REST API can be added later over the same tool functions.

The owner chose approach 1 by accepting the proposal, and chose "owner approves each send" over "agent sends by itself".

## How it works

### Access keys

- Settings gets an **Agent access** panel: a list of keys (name, access level, created, last used) with "Create a key" and "Revoke".
- Creating a key opens a dialog: name, and access level **Read only** or **Read and prepare**. On save the key is shown once, with a copy button and the address to give the agent (`${APP_URL}/api/mcp`).
- A key looks like `imk_` plus 32 random bytes in base64url. Only its SHA-256 hash is stored, with a short visible prefix for telling keys apart.
- The agent sends it as `Authorization: Bearer <key>`. A missing, wrong or revoked key gets 401 and nothing else.
- Revoking takes effect on the next request. Send requests made by that key and still waiting go back to draft (builder's call: a key is revoked because it is no longer trusted).

### The endpoint

- `POST /api/mcp`, added to the public paths in `proxy.ts` (it does its own key check).
- Built with the official MCP TypeScript SDK, in stateless mode. Server name `inboxmill`.
- Rate limit per key: 120 requests a minute, answered with 429 beyond that. In memory is enough for one app process.
- Every tool validates its input with zod and answers errors in plain words the agent can act on ("No contact with that id.").

### Tools

Read (both access levels):

| Tool | What it does |
|---|---|
| `get_overview` | Audience counts, whether a mail provider is connected, last 30 days' numbers |
| `search_contacts` | By text and/or a filter; pages of 50 |
| `get_contact` | One contact with tags, fields, status |
| `list_tags`, `list_fields` | Names in use |
| `list_filters`, `count_filter` | Saved filters; how many subscribed people a filter matches |
| `list_campaigns`, `get_campaign` | With status and numbers |
| `preview_campaign` | The rendered HTML and text for a sample contact |
| `get_campaign_report` | Numbers, clicked links, and recipients by outcome (paged) |

Prepare (needs "Read and prepare"):

| Tool | What it does |
|---|---|
| `add_contact` | Adds or updates one person. A new person requires `consent: true`, meaning they agreed to get email; without it the tool refuses. The contact keeps a lasting note of which key added it and that consent was stated (builder's call), shown on the contact's page. |
| `update_contact` | Name and fields |
| `set_contact_tags` | Replaces the tags |
| `unsubscribe_contact` | Unsubscribes. There is no tool to re-subscribe. |
| `save_filter` | Creates or updates a saved filter |
| `create_campaign`, `update_campaign`, `duplicate_campaign` | Drafts only. Blocks or HTML, subject, preview text, audience. |
| `send_test` | Sends the test email to the owner's address only |
| `request_send` | Asks the owner to send the campaign now or at a given time. See below. |
| `withdraw_send_request` | Takes the request back |
| `pause_campaign` | Pauses a campaign that is sending |
| `cancel_schedule` | Turns a scheduled campaign back into a draft |

Not offered: resume (it puts email back in motion, so the owner does it), delete, import, settings.

### Asking for a send, and approving it

- `request_send(campaign_id, send_at?, note?)` runs the same checks as "Send" in the editor (provider connected, subject present, at least one recipient, time in the future). If they pass, the campaign gets the new status **Waiting for approval** and stores the requested time, the note, the key that asked, and the recipient count at that moment.
- A campaign waiting for approval cannot be edited by anyone. To change it, the request is withdrawn (by the agent) or declined (by the owner); it is then a draft again. This is what guarantees the owner approves exactly what goes out.
- The owner sees it in three places: a line in Home's start list ("1 campaign waits for your approval"), a "Waiting for approval" tab and badge in the campaign list, and the campaign's page.
- The campaign's page shows who asked (key name), when, the note, the audience and current recipient count, the requested time, the full preview, and two buttons: **Approve and send** (or "Approve and schedule") and **Decline**.
- **The owner approves the exact people, not only the filter (builder's call, follows from the owner's rule).** On approval the recipient list is fixed at once, also for a scheduled send. This differs from a schedule the owner sets by hand, where people who join before the send time are included. Without this, an agent could add or tag contacts after approval and reach people the owner never saw.
- Approve calls the existing `startCampaign`, extended to fix recipients at approval for these campaigns. If the requested time has passed by then, the owner is told and can send now or decline. Decline returns it to draft; an optional reason is stored so the agent can read it with `get_campaign`.
- The agent learns the outcome by reading the campaign. Nothing is pushed to it.

### Activity record

- Every tool call is recorded: key, tool, a short summary of the input (ids and names, never email bodies or whole contact lists), whether it worked, and the time.
- Settings → Agent access → "Activity" opens a dialog with the latest 200 entries, filterable by key.
- Records older than 90 days are removed by the worker's existing minute job (once a day is enough).

## Data

- New table `agent_keys`: id, name, prefix, hash, access level, created, last used, revoked at.
- New table `agent_actions`: id, key id, tool, summary, ok, error, created.
- `contacts`: new column for where the contact came from (for example "Agent key: Janus, consent stated"), kept for good.
- `campaigns`: new status `awaiting_approval`; new columns for requested time, request note, requesting key, requested at, decline reason.

## Open question for the owner

Access is by key in a request header. That works for Claude Code, Janus and any client built on the MCP SDKs. Claude on the web and its app connectors accept only OAuth sign-in or no sign-in for custom servers, as far as the reviewer and I know (not verified), so they could not connect with a key. If those must work, OAuth has to move from "non-goal" into this design, which is a noticeably bigger build.

## Testing

- Unit and database tests for: key creation and hash-only storage; wrong, revoked and read-only keys; every tool against a real test database; `request_send` checks; approve, decline, withdraw; editing blocked while waiting; activity recorded; rate limit.
- One test drives the endpoint with the SDK's own client, end to end: connect with a key, list tools, create a campaign, request a send, and confirm nothing was sent until approval.
- The Playwright run gets one more leg: owner creates a key, a scripted MCP client prepares and requests a send, owner approves in the browser, mail arrives.

## Left to the builder

- File layout under `lib/mcp/` and `app/api/mcp/`.
- Exact tool input and output shapes, as long as ids, statuses and counts are present and errors are plain.
- Wording and layout of the new panel, dialogs and approval screen, following the existing design.
- SDK version and the exact way to mount it in a Next.js 16 route handler (read `node_modules/next/dist/docs/` first, per AGENTS.md).
