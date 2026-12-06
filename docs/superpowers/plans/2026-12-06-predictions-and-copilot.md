# Predictions and Copilot Implementation Plan

> **Changed by the owner on 2026-12-07:** "Janus should be the brain of the app, integrated inside as a chat experience; it can control the whole app, the code and the database." Everything below about Copilot (a chat on the owner's Anthropic key with a tool loop inside the app) is replaced: the chat talks to the owner's Janus over Janus's own API (`/v1/chat/completions`, session header `X-Janus-Session-Id`), and Janus works in the app through the existing door `/api/mcp`. Built so far: `lib/janus/`, `/janus`, `/api/janus/chat`, Settings → Janus. Not decided yet, and so not built: whether Janus may send without the owner's approval, and how Janus gets at the code and the database. Predictions and Reports are unchanged.


> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Per-customer predictions the owner can see and filter on, a Reports page with real numbers, and a Copilot chat that works in the app through the existing agent tools.

**Architecture:** Predictions are arithmetic over the `orders` table, recomputed by the worker into a `predictions` table and exposed through filter conditions. Reports reads existing tables. Copilot is a server-side tool loop against the Anthropic Messages API with the owner's own key, running the `lib/mcp` tool definitions in-process under a built-in agent key.

**Tech Stack:** Next.js 16, Drizzle/Postgres, vitest, `@anthropic-ai/sdk`.

**Spec:** `docs/superpowers/specs/2026-12-06-predictions-and-copilot-design.md`

## Global Constraints

- Public repo: no secrets; `@example.com` addresses in tests.
- Settings are edited in modal dialogs.
- Read `node_modules/next/dist/docs/` before using a Next API not used elsewhere in the repo.
- Money is integer cents in `bigint` columns; sums in SQL as `::bigint`, read with `Number()`.
- Only orders with status in `COUNTED` (`lib/shop/link.ts`) and the shop's currency count.
- Copilot never gets a tool that sends, changes people, or changes settings.
- The API key is stored with `encryptSecret` and never returned to the browser.

## Review Focus

- A contact with orders only in another currency, or only refunded ones: no prediction row, no crash, not matched by prediction filters.
- Two orders on the same day (gap 0): the gap never goes below 1 day, no division by zero.
- The model returns a tool name that is not offered, or arguments that fail validation: Copilot tells the model, does not crash, and nothing runs.
- The provider answers 401, 429 or 529, or times out: the owner reads a plain sentence, and the conversation is not lost.
- A very long conversation or a huge tool result: what is sent to the model stays bounded (40 messages, 20,000 characters per tool result).

---

### Task 1: Predictions

**Files:**
- Modify: `db/schema.ts` (table `predictions`), migration via `pnpm db:generate`
- Create: `lib/predictions/compute.ts`
- Modify: `lib/contacts/filter-types.ts`, `lib/contacts/filter.ts`, `components/filter-builder.tsx`
- Modify: `worker/run.ts` (nightly, and after a shop sync that changed orders)
- Modify: `lib/mcp/tools-read.ts` (`get_contact`)
- Test: `tests/predictions.test.ts`

**Interfaces:**
- Produces: `computePredictions(now?: Date): Promise<number>` (rows written); `getPrediction(contactId): Promise<Prediction | null>` with `Prediction = { orders: number; avgOrderCents: number; gapDays: number; lastOrderAt: Date; nextOrderAt: Date; risk: "low" | "medium" | "high"; expectedCents: number; currency: string }`; `predictionCounts(): Promise<{ low: number; medium: number; high: number }>`.
- Filter conditions: `{ type: "churn_risk"; risk: "low" | "medium" | "high" }`, `{ type: "next_order"; days: number }` (next order on or before now + days), `{ type: "expected_spend"; min: number }` (in the shop's currency units).

- [ ] Tests with fixed histories: regular buyer (orders 90, 60, 30 days ago, 20.00 each, typical gap from fallback 60) → gap `(30+30+60)/3 = 40`, next order in 10 days, risk low (30/40 = 0.75), expected `2000 × 365/40 × 0.9` cents rounded; one-order buyer; overdue buyer (risk high at ratio ≥ 3); refunded and other-currency orders ignored; same-day orders; prediction removed when orders are deleted; shop typical gap uses the median when 5 or more gaps exist.
- [ ] Run: `npx vitest run tests/predictions.test.ts` → FAIL (module missing).
- [ ] Implement in SQL where simple, JS for the per-person arithmetic; one upsert per 500 contacts; delete rows not recomputed.
- [ ] Filter tests in the same file: each of the three conditions matches the right people.
- [ ] Wire the worker; `get_contact` returns `prediction`.
- [ ] Run the file → PASS. Commit.

### Task 2: Reports

**Files:**
- Create: `lib/reports.ts`
- Replace: `app/(app)/reports/page.tsx`
- Test: `tests/reports.test.ts`

**Interfaces:**
- Produces: `report(days: 30 | 90, now?: Date): Promise<{ sent: number; opened: number; clicked: number; unsubscribed: number; newSubscribers: number; orders: number; revenueCents: number; currency: string; texts: { sms: number; whatsapp: number; push: number }; daily: { day: string; sent: number }[]; top: { id: string; name: string; flow: boolean; sent: number; revenueCents: number }[] }>`.

- [ ] Test: seeded campaign with sends, opens, clicks, an unsubscribe and an attributed order → exact numbers; a send older than the window is left out.
- [ ] FAIL, implement, PASS. Screen with a 30/90 switch (`?days=`). Commit.

### Task 3: Copilot engine

**Files:**
- Modify: `db/schema.ts` (`copilot_messages`; `agent_keys.builtIn boolean default false`)
- Create: `lib/copilot/settings.ts`, `lib/copilot/run.ts`
- Modify: `lib/mcp/keys.ts` (built-in key excluded from `listKeys` creation paths, cannot authenticate from outside)
- Test: `tests/copilot.test.ts`, `tests/helpers/anthropic.ts` (fake server)

**Interfaces:**
- `getCopilotSettings(): Promise<{ model: string; hasKey: boolean }>`, `saveCopilotSettings({ apiKey, model })`, `removeCopilotKey()`.
- `ask(text: string): Promise<{ ok: true; reply: string; actions: string[] } | { ok: false; error: string }>`; `conversation(): Promise<{ id: string; role: "user" | "assistant"; text: string; actions: string[]; at: Date }[]>`; `clearConversation()`.
- `COPILOT_TOOLS: string[]`: every read tool plus `save_filter`, `create_campaign`, `update_campaign`, `duplicate_campaign`, `request_send`, `withdraw_send_request`.
- Base URL override for tests: `process.env.ANTHROPIC_BASE_URL`.

- [ ] Tests as listed in the spec's Testing section and this plan's Review Focus.
- [ ] FAIL, implement, PASS. Commit.

### Task 4: Copilot screens

**Files:**
- Replace: `app/(app)/copilot/page.tsx`; create `app/(app)/copilot/chat.tsx`, `app/(app)/copilot/actions.ts`
- Create: `app/(app)/settings/copilot-panel.tsx`; modify `app/(app)/settings/page.tsx`, `app/(app)/settings/channel-actions.ts` or a new `copilot-actions.ts`

- [ ] Chat screen (conversation, starters when empty, "New conversation", what Copilot did under each answer, plain errors, a note with a link to Settings when no key).
- [ ] Settings dialog for key and model with the data notice.
- [ ] `tsc`, build.

### Task 5: Where predictions show, browser run, README

- [ ] Contact page panel "What we expect"; Home line for high-risk customers; remove Preview marks that no longer apply.
- [ ] e2e leg: predictions after the shop leg; Copilot against the fake server.
- [ ] README: Predictions, Reports, Copilot sections; "What is a preview" updated.
- [ ] Full suite, build, e2e. Commit.
