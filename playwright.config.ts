import { tmpdir } from "node:os";
import { defineConfig } from "@playwright/test";

// The end-to-end run uses its own database and port, so it never touches development data.
export const E2E = {
  port: 3998,
  // Always the same: after a failed test Playwright starts over, and the app still has the old address of the mail server.
  smtpPort: 3993,
  env: {
    E2E: "1",
    DATABASE_URL: process.env.E2E_DATABASE_URL ?? "postgres://localhost:5432/inboxmill_test",
    APP_URL: "http://localhost:3998",
    APP_SECRET: "e2e-secret-e2e-secret-e2e-secret-0123456789",
    // Where the stand-in for Zernio listens during the run.
    ZERNIO_API_BASE: "http://127.0.0.1:3996",
    // And the stand-in for Twilio.
    TWILIO_API_BASE: "http://127.0.0.1:3995",
    // And the stand-in for Meta's ads API.
    META_API_BASE: "http://127.0.0.1:3994",
    MEDIA_DIR: process.env.E2E_MEDIA_DIR ?? `${tmpdir()}/inboxmill-e2e-media`,
    // The webhook receiver in the run listens on this machine.
    WEBHOOK_ALLOW_PRIVATE: "1",
  },
};

export default defineConfig({
  testDir: "e2e",
  timeout: 20 * 60_000,
  expect: { timeout: 30_000 },
  workers: 1,
  fullyParallel: false,
  reporter: "list",
  globalSetup: "./e2e/global-setup.ts",
  use: {
    baseURL: E2E.env.APP_URL,
    // A click on something that never appears fails after a minute instead of waiting out the whole test.
    actionTimeout: 60_000,
    navigationTimeout: 3 * 60_000,
    // Set E2E_CHROMIUM to use a browser that is already installed instead of Playwright's own.
    launchOptions: { executablePath: process.env.E2E_CHROMIUM || undefined },
  },
  webServer: {
    command: `pnpm exec next dev -p ${E2E.port}`,
    url: `${E2E.env.APP_URL}/sign-in`,
    env: E2E.env,
    timeout: 5 * 60_000,
    reuseExistingServer: false,
  },
});
