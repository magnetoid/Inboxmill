# Shop connection and segments: plan

**Goal:** connect one WooCommerce shop, copy products and orders, join them to contacts, and let saved filters ask about them.
**Spec:** docs/superpowers/specs/2026-12-06-shop-connection-design.md
**Stack:** as the rest of the app (Next.js 16, Drizzle, pg-boss, vitest). No new dependency: `fetch` and `node:crypto`.

## Global constraints
- Public repo: no secrets, `@example.com` in tests. Settings are edited in modal dialogs.
- The shop secret is stored with `encryptSecret` and never returned to the browser or to agents.
- Counting rule in one place: `COUNTED = ['processing','completed']`.

## Review focus
1. A webhook with a wrong or missing signature, or a huge body: refused, nothing stored.
2. The shop answers slowly, with an error page, or with HTML instead of JSON: the job records the error and tries again later; the app keeps working.
3. The same order arriving twice (webhook and copy job at once): one row, latest data.
4. A filter condition with odd numbers (negative days, huge counts): refused by validation, never reaches SQL as text.
5. An order whose email belongs to nobody, then that person subscribes: the order appears on their page.

## Tasks
1. **Data and WooCommerce client.** `db/schema.ts` (shops, products, orders), migration; `lib/shop/woo.ts` (`wooClient`, `verifyWebhook`); `tests/helpers/woo.ts` (fake shop); `lib/shop/connection.ts` (`connectShop`, `getShop`, `disconnectShop`). Tests: `tests/shop-connection.test.ts`.
2. **Copy job and webhooks.** `lib/shop/sync.ts` (`syncShop`, `storeOrder`, `storeProduct`, `linkOrders`, `attribute`); `app/api/webhooks/shop/route.ts`; worker job `shop.sync`; `upsertContact` and import call `linkOrders`. Tests: `tests/shop-sync.test.ts`.
3. **Conditions.** `lib/contacts/filter-types.ts`, `lib/contacts/filter.ts`; words in `describeFilter`. Tests: `tests/segments.test.ts`.
4. **Numbers.** `lib/shop/stats.ts` (`shopOverview`, `contactOrders`, `campaignRevenue`). Tests in `tests/shop-sync.test.ts`.
5. **Screens.** Settings Shop panel and dialog, contact orders, campaign report and Home numbers, filter builder kinds.
6. **MCP.** Three read tools, `get_contact` order summary, filter help. Tests: `tests/mcp-read.test.ts`.
7. **Browser run and README.**
