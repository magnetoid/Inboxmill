import { AsyncLocalStorage } from "node:async_hooks";

// Test environment. Values are for local tests only.
process.env.DATABASE_URL ??= "postgres://localhost:5432/inboxmill_test";
process.env.APP_URL ??= "http://localhost:3999";
process.env.APP_SECRET ??= "test-secret-test-secret-test-secret-0123456789";

// A Next server sets this before anything else (next/dist/server/node-environment-baseline.js). Without it, whichever test file loads
// a part of Next first decides whether cookies and headers work in the files after it.
(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage ??= AsyncLocalStorage;
