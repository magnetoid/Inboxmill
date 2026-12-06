# Inboxmill MCP Server Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An AI agent with an access key can read and prepare everything in Inboxmill over MCP, and can only ask for a send, which the owner approves in the app.

**Architecture:** A stateless MCP endpoint at `POST /api/mcp` inside the Next.js app, built on the official SDK's web-standard transport. Tools are thin wrappers over the existing functions in `lib/`. Keys are stored as SHA-256 hashes; every tool call is recorded. A new campaign status holds agent send requests until the owner approves, at which point the recipient list is fixed.

**Tech Stack:** Next.js 16.5 route handler, `@modelcontextprotocol/sdk` 1.32 (`McpServer`, `WebStandardStreamableHTTPServerTransport`, and its `Client` + `StreamableHTTPClientTransport` in tests), zod 4, Drizzle + Postgres, vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-06-mcp-server-design.md`

## Global Constraints

- An agent never causes email to real people without the owner's approval. No tool starts, resumes or schedules a send.
- A key is never stored or shown again in readable form: only its SHA-256 hash and an 8-character prefix are kept.
- Tools call the existing `lib/` functions; no second copy of business rules.
- Not offered over MCP: delete of anything, CSV import, settings, resume, re-subscribe.
- Key format: `imk_` + 32 random bytes as base64url. Sent as `Authorization: Bearer <key>`.
- Rate limit: 120 requests per minute per key, then HTTP 429.
- Settings are edited in modal dialogs. Follow the provider dialog pattern in `app/(app)/settings/provider-form.tsx` (submit by hand, not as a form action).
- Public repo: no secrets; `@example.com` in tests. Commit messages end with the Co-Authored-By line. No push without the owner's OK.
- Read `node_modules/next/dist/docs/` before using a Next API you are unsure of (AGENTS.md).
- Test command: `npm test`. Type check: `npx tsc --noEmit`.

## Review Focus

1. **A key with one wrong character, a revoked key, or no header** gets 401 with no tool list and no hint which part was wrong. (Test in Task 3.)
2. **A read-only key calling a prepare tool** is refused with a plain message and changes nothing. (Test in Task 4.)
3. **The audience changing after approval.** Contacts added or tagged between approval and a scheduled send time do not receive the campaign; people who unsubscribe in between are still skipped. (Test in Task 2.)
4. **Editing a campaign that waits for approval**, by the agent or in the editor, is refused; so is a second `request_send`. (Test in Task 2.)
5. **Oversized or odd tool input**: a 1 MB subject, a filter that is not a filter, a page number of -1 or 10 million, an id that is not a uuid. Each gets a plain error, never a crash or a database error text. (Tests in Tasks 3 and 4.)

---

## File structure

```
db/schema.ts                         + agent_keys, agent_actions, contacts.source, campaigns approval columns
lib/mcp/keys.ts                      create / verify / revoke / list keys
lib/mcp/activity.ts                  record / list / prune agent actions
lib/mcp/rate-limit.ts                per-key counter
lib/mcp/server.ts                    buildServer(key) -> McpServer with tools registered
lib/mcp/tools-read.ts                read tools
lib/mcp/tools-prepare.ts             prepare tools
lib/mcp/tool.ts                      shared wrapper: access check, zod errors, activity record
lib/campaigns/approval.ts            request / withdraw / approve / decline
app/api/mcp/route.ts                 POST handler
app/(app)/settings/agent-access.tsx  panel + dialogs (client)
app/(app)/settings/agent-actions.ts  server actions
app/(app)/campaigns/[id]/approval.tsx approval panel (client)
tests/mcp-keys.test.ts, tests/approval.test.ts, tests/mcp-read.test.ts, tests/mcp-prepare.test.ts
tests/helpers/mcp.ts                 connect an SDK client to the route handler in-process
e2e/full-run.spec.ts                 + agent leg
```

---

### Task 1: Keys, activity record and the Settings panel

**Files:** Modify `db/schema.ts`, `app/(app)/settings/page.tsx`, `worker/run.ts`. Create `lib/mcp/keys.ts`, `lib/mcp/activity.ts`, `app/(app)/settings/agent-access.tsx`, `app/(app)/settings/agent-actions.ts`, `tests/mcp-keys.test.ts`, migration via `pnpm db:generate`.

**Interfaces — Produces:**

```ts
// db/schema.ts
agentKeys: id, name text, prefix text, hash text unique, access "read" | "prepare", createdAt, lastUsedAt ts null, revokedAt ts null
agentActions: id, keyId uuid -> agent_keys (cascade), tool text, summary text, ok boolean, error text null, createdAt; index (created_at)
contacts.source: text null
campaigns: status enum + "awaiting_approval"; requestedSendAt ts null, requestNote text null, requestedByKeyId uuid null -> agent_keys (set null),
           requestedAt ts null, requestedRecipients integer null, declineReason text null, recipientsFixedAt ts null

// lib/mcp/keys.ts
export type AgentAccess = "read" | "prepare";
export type AgentKey = { id: string; name: string; prefix: string; access: AgentAccess; createdAt: Date; lastUsedAt: Date | null; revokedAt: Date | null };
export function createKey(input: { name: string; access: AgentAccess }): Promise<{ key: AgentKey; secret: string }>; // secret returned once
export function verifyKey(secret: string | null | undefined): Promise<AgentKey | null>; // null for unknown, malformed or revoked; updates lastUsedAt at most once a minute
export function revokeKey(id: string): Promise<void>; // also returns that key's awaiting_approval campaigns to draft
export function listKeys(): Promise<AgentKey[]>; // newest first, revoked included

// lib/mcp/activity.ts
export function recordAction(a: { keyId: string; tool: string; summary: string; ok: boolean; error?: string }): Promise<void>; // summary cut to 300 chars; never throws
export function listActions(opts?: { keyId?: string; limit?: number }): Promise<{ id: string; keyName: string; tool: string; summary: string; ok: boolean; error: string | null; createdAt: Date }[]>; // default 200
export function pruneActions(olderThanDays?: number): Promise<number>; // default 90
```

**Screen:** Settings gets an "Agent access" panel under Mail provider: one line of explanation ("Let an AI agent work in Inboxmill. It can prepare campaigns; you approve every send."), the address `${APP_URL}/api/mcp`, a table of keys (name, access, prefix…, created, last used or "never", "Revoked" badge), buttons "Create a key" and "Activity". "Create a key" dialog: name, access radio ("Read only" / "Read and prepare"), Save; then the dialog shows the key once with "Copy" and the sentence "You will not see this key again." Revoke asks to confirm in a dialog. "Activity" dialog: latest 200 actions, a key filter.

- [ ] **Step 1: Failing tests** in `tests/mcp-keys.test.ts`:
  - `createKey` returns a secret matching `/^imk_[A-Za-z0-9_-]{43}$/`; the row's `hash` is not the secret and no column contains it.
  - `verifyKey(secret)` returns the key; with one character changed, `null`; `null`/`""`/`"Bearer x"` → `null`.
  - after `revokeKey`, `verifyKey` → `null`, and `listKeys` still shows it with `revokedAt` set.
  - `recordAction` then `listActions` returns it with the key's name; a 1,000-character summary is stored as 300.
  - `pruneActions(90)` deletes a row dated 91 days ago and keeps one dated 89 days ago.
- [ ] **Step 2:** Run `npx vitest run tests/mcp-keys.test.ts`. Expected: FAIL (modules missing).
- [ ] **Step 3:** Schema + `pnpm db:generate`; implement `keys.ts` (hash with `createHash("sha256")`, lookup by hash) and `activity.ts`.
- [ ] **Step 4:** Run the test file. Expected: PASS.
- [ ] **Step 5:** Server actions (`createKeyAction`, `revokeKeyAction`, `listActionsAction`, each calling `requireOwner`), the panel and dialogs; `worker/run.ts` recover tick calls `pruneActions()` when the minute is 0 of hour 3 UTC.
- [ ] **Step 6:** `npm test && npx tsc --noEmit`. Expected: all pass. Commit `feat: agent access keys and activity record`.

### Task 2: Send requests and owner approval

**Files:** Create `lib/campaigns/approval.ts`, `app/(app)/campaigns/[id]/approval.tsx`, `tests/approval.test.ts`. Modify `lib/campaigns/send.ts`, `lib/campaigns/service.ts`, `lib/mcp/keys.ts` (revoke), `app/(app)/campaigns/actions.ts`, `app/(app)/campaigns/[id]/page.tsx`, `app/(app)/campaigns/page.tsx`, `app/(app)/campaigns/[id]/edit/page.tsx`, `app/(app)/page.tsx`, `components/status-badge.tsx`.

**Interfaces — Consumes:** `startCampaign`, `getCampaign`, `countRecipients`, `getActiveProvider`, `AgentKey`.

**Produces:**

```ts
// lib/campaigns/approval.ts
export const WAITING = "This campaign waits for the owner's approval and cannot be changed. Withdraw the request first.";
type R<T = object> = ({ ok: true } & T) | { ok: false; error: string };
export function requestSend(campaignId: string, opts: { keyId: string; at?: Date; note?: string }): Promise<R<{ recipients: number }>>;
// same refusals as startCampaign (missing campaign, not a draft, no provider, no subject, nobody matches, time not in the future); note cut to 500 chars
export function withdrawRequest(campaignId: string): Promise<R>;            // awaiting_approval -> draft
export function declineRequest(campaignId: string, reason?: string): Promise<R>; // -> draft, stores declineReason (500 chars)
export function approveRequest(campaignId: string, opts?: { sendNow?: boolean }): Promise<R<{ recipients: number; scheduled: boolean }>>;
// if requestedSendAt is in the past and !sendNow -> { ok:false, error: "The requested time has passed. Send now or decline." }

// lib/campaigns/send.ts
startCampaign(id, opts: { at?: Date; fixRecipientsNow?: boolean; from?: "draft" | "awaiting_approval" })
// fixRecipientsNow + at: inserts the sends rows and links now, sets recipientsFixedAt, status "scheduled".
// freeze(): when recipientsFixedAt is set, does not insert further sends rows.

// lib/campaigns/service.ts
updateCampaign: throws Error(WAITING) when status is awaiting_approval. deleteCampaign: same.
```

**Screens:** Campaign page for an awaiting campaign shows an approval panel: "<key name> asks to send this campaign", when asked, the note, "To: N people (now)" with the audience name, requested time or "as soon as you approve", the preview (reuse `preview.tsx`), buttons "Approve and send" / "Approve and schedule" and "Decline" (decline opens a dialog with an optional reason). Campaign list: tab "Waiting for approval" and badge. Home start list: "N campaign(s) wait for your approval" linking to that tab. The editor page redirects an awaiting campaign to its report page. A declined draft shows "Declined: <reason>" on the editor until the next request.

- [ ] **Step 1: Failing tests** in `tests/approval.test.ts` (fake SMTP, as in `tests/send.test.ts`):
  - `requestSend` on a ready draft → `{ ok: true, recipients: 2 }`, status `awaiting_approval`, zero `sends` rows, zero messages.
  - refusals: no provider; empty subject; nobody matches; `at` in the past → `"Choose a time in the future."`; already awaiting → `ALREADY_SENT`-style refusal. Campaign stays a draft in each case.
  - `updateCampaign` on an awaiting campaign rejects with `WAITING`; `deleteCampaign` too.
  - `withdrawRequest` → draft, editable again. `declineRequest(id, "Wrong list")` → draft with `declineReason`.
  - `approveRequest` (no time) then `runCampaign` → 2 messages, status `sent`.
  - Review Focus 3: `requestSend` with `at` in 1 hour; `approveRequest` → status `scheduled`, 2 `sends` rows exist, `recipientsFixedAt` set. Then add a third contact and unsubscribe one of the two. Move `scheduledAt` to the past, `runCampaign` → exactly 1 message; the third contact got nothing; the unsubscribed row is `skipped`.
  - requested time passed: `approveRequest` → the error above; `approveRequest(id, { sendNow: true })` → ok.
  - `revokeKey` of the requesting key returns the awaiting campaign to draft.
- [ ] **Step 2:** Run `npx vitest run tests/approval.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement `approval.ts`, the `startCampaign`/`freeze` changes, the service guards, the revoke hook.
- [ ] **Step 4:** Run the test file. Expected: PASS.
- [ ] **Step 5:** Server actions `approveRequestAction`, `declineRequestAction` (each `requireOwner`), the approval panel, list tab, Home line, editor redirect, badge.
- [ ] **Step 6:** `npm test && npx tsc --noEmit`. Commit `feat: send requests wait for the owner's approval`.

### Task 3: MCP endpoint and read tools

**Files:** Create `lib/mcp/tool.ts`, `lib/mcp/rate-limit.ts`, `lib/mcp/server.ts`, `lib/mcp/tools-read.ts`, `app/api/mcp/route.ts`, `tests/helpers/mcp.ts`, `tests/mcp-read.test.ts`. Modify `proxy.ts` (public path `^/api/mcp$`).

**Interfaces — Consumes:** `verifyKey`, `recordAction`, and the list/get functions in `lib/contacts/*`, `lib/campaigns/service.ts`, `lib/campaigns/stats.ts`.

**Produces:**

```ts
// lib/mcp/tool.ts
export type ToolDef<S extends z.ZodRawShape> = { name: string; title: string; description: string; access: AgentAccess; input: S;
  summary(args: z.infer<z.ZodObject<S>>): string; run(args: z.infer<z.ZodObject<S>>, key: AgentKey): Promise<unknown> };
export class ToolError extends Error {} // message is shown to the agent as is
export function register(server: McpServer, key: AgentKey, def: ToolDef<any>): void;
// refuses when def.access === "prepare" and key.access === "read": "This key is read only."
// result: { content: [{ type: "text", text: JSON.stringify(result) }] }; errors: isError true with ToolError's message,
// or "Something went wrong on the server." for anything else (logged with console.error); always records the action.

// lib/mcp/rate-limit.ts
export function allow(keyId: string, now?: number): boolean; // 120 per rolling minute

// lib/mcp/server.ts
export function buildServer(key: AgentKey): McpServer; // name "inboxmill", version from package.json

// app/api/mcp/route.ts
export async function POST(req: Request): Promise<Response>; // 401 JSON { error: "Unauthorized" } | 429 | transport.handleRequest(req)
export async function GET(): Promise<Response>; // 405

// tests/helpers/mcp.ts
export function connect(secret: string): Promise<Client>; // SDK Client over StreamableHTTPClientTransport with a fetch that calls POST() directly
export function call(client: Client, name: string, args?: object): Promise<{ ok: boolean; data: any; text: string }>;
```

Read tools (all `access: "read"`): `get_overview`, `search_contacts { query?, filter?, page? }`, `get_contact { id }`, `list_tags`, `list_fields`, `list_filters`, `count_filter { filter }`, `list_campaigns { status? }`, `get_campaign { id }`, `preview_campaign { id }`, `get_campaign_report { id, outcome?, page? }`. Ids are `z.uuid()`; `page` is `z.number().int().min(1).max(10000)`; filters go through `parseFilter` and a failure becomes `ToolError("That is not a valid filter.")`. Page size 50. Contact results carry id, email, names, status, tags, fields. `get_campaign` includes status, subject, audience, numbers, `requestedSendAt`, `declineReason`.

- [ ] **Step 1: Failing tests** in `tests/mcp-read.test.ts`:
  - Review Focus 1: `POST` with no header, a key with one character changed, and a revoked key each answer 401 with body `{"error":"Unauthorized"}`.
  - with a read key: `client.listTools()` contains exactly the read tools plus the prepare tools registered so far (assert the read names are present).
  - `search_contacts { query: "ana" }` finds a seeded contact; `get_contact` with a random uuid → `ok: false`, text `"No contact with that id."`.
  - Review Focus 5: `get_contact { id: "x" }`, `search_contacts { page: -1 }`, `search_contacts { page: 10000000 }`, `count_filter { filter: { nope: true } }` each give `ok: false` and a text with no "syntax", "relation" or "drizzle" in it.
  - `get_campaign_report` after a send shows `delivered` equal to the messages in the fake SMTP.
  - each successful and failed call leaves one `agent_actions` row.
  - the 121st call within a minute answers 429 (`allow` unit-tested with injected time; one route-level check).
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Implement. The route builds a fresh `McpServer` and `WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })` per request.
- [ ] **Step 4:** Run it. Expected: PASS.
- [ ] **Step 5:** `npm test && npx tsc --noEmit && pnpm build`. Commit `feat: MCP endpoint with read tools`.

### Task 4: Prepare tools

**Files:** Create `lib/mcp/tools-prepare.ts`, `tests/mcp-prepare.test.ts`. Modify `lib/mcp/server.ts`, `lib/contacts/service.ts` (`upsertContact` accepts `source?: string`, stored only when the contact is new), `app/(app)/audience/…` contact page shows the source.

**Interfaces — Consumes:** `register`, `ToolError`, `requestSend`, `withdrawRequest`, `pauseCampaign`, `cancelCampaign`, `sendTest`, contact and campaign service functions, `parseBlocks`.

Tools (all `access: "prepare"`): `add_contact { email, first_name?, last_name?, tags?, fields?, consent? }`, `update_contact { id, first_name?, last_name?, fields? }`, `set_contact_tags { id, tags }`, `unsubscribe_contact { id }`, `save_filter { id?, name, filter }`, `create_campaign { name }`, `update_campaign { id, name?, subject?, preview_text?, mode?, blocks?, html?, filter? }`, `duplicate_campaign { id }`, `send_test { id }`, `request_send { id, send_at?, note? }`, `withdraw_send_request { id }`, `pause_campaign { id }`, `cancel_schedule { id }`.

Rules: strings are capped (`subject` 300, `html` 500,000, names 200, `note` 500, at most 50 tags of 50 characters, at most 50 fields). `add_contact` for an address that does not exist yet without `consent: true` → `ToolError("Add consent: true to confirm this person agreed to get email.")`; source stored as `Agent key: <name>, consent stated`. `send_test` goes to the owner's address (the single `user` row). `update_campaign` on a non-draft → plain refusal. `send_at` is an ISO date string.

- [ ] **Step 1: Failing tests** in `tests/mcp-prepare.test.ts`:
  - Review Focus 2: with a read key, `create_campaign` → `ok: false`, `"This key is read only."`, no campaign row.
  - `add_contact` new without consent → refused, no row; with `consent: true` → row with the source text; for an existing address without consent → updated, source unchanged.
  - `unsubscribe_contact` then `add_contact` for the same address does not re-subscribe.
  - `create_campaign` + `update_campaign` with a text block and subject, then `preview_campaign` shows the text.
  - Review Focus 5: `update_campaign` with a 1 MB subject, and with `blocks: "nope"` → `ok: false`, plain text.
  - `request_send` → campaign `awaiting_approval`, zero messages in the fake SMTP; `update_campaign` now refused with the `WAITING` text; second `request_send` refused; `withdraw_send_request` → draft.
  - there is no tool named `send_campaign`, `resume_campaign`, `delete_*` or `import_*` in `listTools()`.
  - `send_test` delivers one message to the owner's address only.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run it. Expected: PASS.
- [ ] **Step 5:** `npm test && npx tsc --noEmit`. Commit `feat: MCP prepare tools`.

### Task 5: End-to-end run and README

**Files:** Modify `e2e/full-run.spec.ts`, `README.md`.

- [ ] **Step 1:** Add a second test to the spec (after the first, same server): the owner creates a "Read and prepare" key in Settings and the test reads the key from the dialog; an SDK client connects to `${APP_URL}/api/mcp` with it, calls `create_campaign`, `update_campaign`, `request_send`; the fake SMTP count is unchanged; the owner opens the campaign, presses "Approve and send"; the page reaches "Sent" and the SMTP count grew by the subscribed contacts; Settings → Activity lists `request_send`.
- [ ] **Step 2:** Run `E2E_CHROMIUM=… pnpm e2e`. Expected: FAIL at the first missing piece; fix until it passes.
- [ ] **Step 3:** README: a section "Let an AI agent work in Inboxmill" — what it can and cannot do, how to create a key, the address, an example client config for Claude Code (`claude mcp add --transport http inboxmill <APP_URL>/api/mcp --header "Authorization: Bearer <key>"`), and that every send needs the owner's approval. Move "MCP server" into "What works today".
- [ ] **Step 4:** `npm test && npx tsc --noEmit && pnpm build`. Commit `feat: agent end-to-end run and README`.
