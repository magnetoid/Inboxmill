# Flows and more channels: plan

**Goal:** flows that send by themselves (email, SMS, WhatsApp, push) with per-channel consent.
**Spec:** docs/superpowers/specs/2026-12-06-flows-and-channels-design.md
**Stack:** as the rest of the app. One new dependency: `web-push` (VAPID signing and payload encryption). Twilio over `fetch`.

## Global constraints
- Public repo: no secrets, `@example.com` and made-up phone numbers (`+15005550006` style) in tests. Settings are edited in modal dialogs.
- A message step checks consent at the moment of sending. Tokens and provider secrets are stored with `encryptSecret`.
- Agents (MCP) can read flows and nothing more; a campaign that belongs to a flow is closed to agent edits and send requests.

## Review focus
1. The worker restarts between "message recorded" and "provider called": nobody gets a message twice; nobody is silently dropped without a record.
2. A person unsubscribes (or replies STOP) while waiting in a flow: the next message of that channel is not sent.
3. The same trigger fires twice at once (two webhooks, signup and confirm): the person is in the flow once.
4. A flow is paused or deleted while people wait: nothing goes out; on resume they continue; on delete their runs go.
5. A webhook from Twilio or a push subscription from a stranger: unsigned or malformed input changes nothing.

## Tasks
1. **Flow data and engine.** `db/schema.ts` (flows, flow_runs, campaigns.flowId), `lib/flows/service.ts` (create, update, setFlowStatus, delete, list, stats), `lib/flows/enter.ts` (`enterFlows(trigger, contactId)`), `lib/flows/engine.ts` (`advanceFlows(now)`). Hooks in signup confirm, new contact, tag added, order stored; daily win-back scan. Campaign engine: flow emails stay "sending". Tests: `tests/flows.test.ts`.
2. **Flow emails closed to agents; campaign lists without them.** `lib/campaigns/service.ts`, MCP tools. Tests in `tests/flows.test.ts`, `tests/mcp-prepare.test.ts`.
3. **Phone and consent.** contacts.phone, smsConsentAt, whatsappConsentAt; contact page; import columns; MCP add/update. Tests: `tests/channels.test.ts`.
4. **Twilio.** `lib/channels/twilio.ts`, settings `lib/channels/settings.ts`, `messages` table, status and STOP webhook `app/api/webhooks/twilio/route.ts` (signature check), quiet hours. Tests with a fake Twilio server.
5. **Push.** `push_subscriptions`, VAPID keys, `/api/site/push` (subscribe), script prompt and `inboxmill-sw.js`, send through `web-push`. Tests with a fake push service.
6. **Screens.** Flows list and editor (real), Settings panels with dialogs, contact page.
7. **MCP read tools, browser run, README.**
