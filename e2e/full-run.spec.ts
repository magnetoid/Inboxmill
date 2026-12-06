import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { startFakeSmtp } from "../tests/helpers/smtp";
import { makeContactsCsv } from "../scripts/make-contacts-csv";
import { E2E } from "../playwright.config";

const OWNER = { name: "Test Owner", email: "owner@example.com", password: "e2e-only-password-1" };

let smtp: Awaited<ReturnType<typeof startFakeSmtp>>;
let worker: ChildProcess;

test.beforeAll(async () => {
  smtp = await startFakeSmtp();
  worker = spawn("pnpm", ["exec", "tsx", "worker/index.ts"], { env: { ...process.env, ...E2E.env }, stdio: "inherit" });
});

test.afterAll(async () => {
  worker?.kill("SIGTERM");
  await smtp?.stop();
});

async function createAndSend(page: Page, name: string, expectPeople: string) {
  await page.goto("/campaigns");
  await page.getByRole("button", { name: "New campaign" }).first().click();
  await page.getByRole("dialog", { name: "New campaign" }).getByPlaceholder("Winter tea letter").fill(name);
  await page.getByRole("button", { name: "Create and edit" }).click();
  await page.waitForURL(/\/campaigns\/[^/]+\/edit$/);

  await page.getByRole("textbox", { name: "Subject", exact: true }).fill("New teas for {{first_name|there}}");
  const add = page.getByText("Add a block").locator("..");
  await add.getByRole("button", { name: "Heading", exact: true }).click();
  await page.getByLabel("Heading", { exact: true }).last().fill("Winter teas are here");
  await add.getByRole("button", { name: "Text", exact: true }).click();
  await page.getByLabel("Text", { exact: true }).last().fill("Hello {{first_name|there}}, three new teas arrived this week.");
  await add.getByRole("button", { name: "Button", exact: true }).click();
  await page.getByLabel("Button label").last().fill("See the teas");
  await page.getByLabel("Button link").last().fill("https://shop.example.com/teas");

  await page.getByRole("button", { name: "Continue to send" }).click();
  const dialog = page.getByRole("dialog", { name: "Send campaign" });
  const send = dialog.getByRole("button", { name: `Send to ${expectPeople} people` });
  await expect(send).toBeEnabled();
  await send.click();
  await page.waitForURL(/\/campaigns\/[^/]+$/);
  await expect(page.getByText("Sent", { exact: true }).first()).toBeVisible({ timeout: 6 * 60_000 });
  return page.url();
}

test("owner sets up, imports, sends, tracks and a reader unsubscribes", async ({ page, request }) => {
  // Set up the owner account
  await page.goto("/setup");
  await page.getByLabel("Your name").fill(OWNER.name);
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.locator("form button").last().click();
  await page.waitForURL((u) => u.pathname === "/");

  // Connect the mail provider
  await page.goto("/settings");
  await page.getByRole("button", { name: "Connect a provider" }).click();
  const provider = page.getByRole("dialog", { name: "Mail provider" });
  await provider.getByLabel("SMTP server").fill("127.0.0.1");
  await provider.getByRole("spinbutton", { name: "Port" }).fill(String(smtp.port));
  await provider.getByLabel("From name").fill("Tea Shop");
  await provider.getByLabel("From address").fill("hello@example.com");
  await provider.getByLabel("Emails per second").fill("200");
  // A failed save says why and keeps what was typed
  await provider.getByLabel("Username").fill("someone");
  await provider.getByRole("button", { name: "Save" }).click();
  await expect(provider.getByRole("alert")).toHaveText("Enter the SMTP password.");
  await expect(provider.getByRole("spinbutton", { name: "Port" })).toHaveValue(String(smtp.port));
  // The fake server needs no login
  await provider.getByLabel("Username").fill("");
  await provider.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("button", { name: "Edit" })).toBeVisible();

  // Import 1,000 contacts
  await page.goto("/audience/import");
  await page.locator('input[type="file"]').setInputFiles({ name: "contacts.csv", mimeType: "text/csv", buffer: Buffer.from(makeContactsCsv(1000)) });
  await page.getByText("These people agreed to receive email from me.").click();
  await page.getByRole("button", { name: "Import contacts" }).click();
  await expect(page.getByRole("link", { name: "See contacts" })).toBeVisible({ timeout: 3 * 60_000 });

  // First campaign reaches everyone
  const report = await createAndSend(page, "Winter tea letter", "1,000");
  expect(smtp.messages).toHaveLength(1000);

  // One reader opens, clicks and unsubscribes
  const mail = smtp.messages[0];
  expect(mail.html).toContain("Winter teas are here");
  const open = mail.html.match(/src="([^"]+\/t\/o\/[^"]+)"/)![1];
  const click = mail.html.match(/href="([^"]+\/t\/c\/[^"]+)"/)![1];
  const unsub = mail.html.match(/href="([^"]+\/u\/[^"]+)"/)![1];
  expect((await request.get(open)).status()).toBe(200);
  const clicked = await request.get(click, { maxRedirects: 0 });
  expect(clicked.status()).toBe(302);
  expect(clicked.headers()["location"]).toBe("https://shop.example.com/teas");

  await page.goto(report);
  const stat = (label: string) => page.getByText(label, { exact: true }).first().locator("..");
  await expect(stat("Delivered")).toHaveText(/^Delivered1,000100\.0% of sent/);
  await expect(stat("Opened")).toHaveText(/^Opened10\.1% of delivered/);
  await expect(stat("Clicked")).toHaveText(/^Clicked10\.1% of delivered/);

  await page.goto(unsub);
  await page.getByRole("button", { name: "Unsubscribe", exact: true }).click();
  await expect(page.getByRole("heading", { name: "You are unsubscribed." })).toBeVisible();

  await page.goto(`/audience?q=${encodeURIComponent(mail.to)}`);
  await expect(page.getByText("Unsubscribed").first()).toBeVisible();

  // Second campaign leaves that reader out
  await createAndSend(page, "Second letter", "999");
  expect(smtp.messages).toHaveLength(1999);
  expect(smtp.messages.slice(1000).some((m) => m.to === mail.to)).toBe(false);
});
