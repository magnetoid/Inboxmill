import { test, expect, type Locator, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startFakeSmtp } from "../tests/helpers/smtp";
import { startFakeWoo, wooOrder, wooProduct, WOO_KEY, WOO_SECRET } from "../tests/helpers/woo";
import { makeContactsCsv } from "../scripts/make-contacts-csv";
import { Client as Db } from "pg";
import sharp from "sharp";
import { signToken } from "../lib/crypto";
import { replyOf } from "../lib/email/survey-links";
import { reviewUrl } from "../lib/reviews/link";
import { E2E } from "../playwright.config";

const OWNER = { name: "Test Owner", email: "owner@example.com", password: "e2e-only-password-1" };

/** From the list beside the email: after the chosen block, or at the end. */
async function addBlock(page: Page, name: string) {
  await page.getByRole("tab", { name: "Blocks", exact: true }).click();
  await page.getByRole("region", { name: "Add a block" }).getByRole("button", { name, exact: true }).click();
}

/** Lets go of a picture from the computer over something, `low` of the way down it. */
async function dropPicture(page: Page, to: Locator, low: number) {
  const png = await sharp({ create: { width: 600, height: 300, channels: 3, background: "#7fb08a" } }).png().toBuffer();
  const box = (await to.boundingBox())!;
  const at = { clientX: box.x + box.width / 2, clientY: box.y + box.height * low };
  const dataTransfer = await page.evaluateHandle((bytes) => {
    const d = new DataTransfer();
    d.items.add(new File([Uint8Array.from(bytes)], "tea.png", { type: "image/png" }));
    return d;
  }, [...png]);
  await to.dispatchEvent("dragover", { dataTransfer, ...at });
  await to.dispatchEvent("drop", { dataTransfer, ...at });
}

let smtp: Awaited<ReturnType<typeof startFakeSmtp>>;
let worker: ChildProcess;

test.beforeAll(async () => {
  smtp = await startFakeSmtp({ port: E2E.smtpPort });
  worker = spawn("pnpm", ["exec", "tsx", "worker/index.ts"], { env: { ...process.env, ...E2E.env }, stdio: "inherit" });
});

test.afterAll(async () => {
  worker?.kill("SIGTERM");
  await smtp?.stop();
});

// The app lets one address sign in ten times a minute, and a fast machine runs more tests than that in a minute.
// So each test signs in from an address of its own, as different people would.
let visitorNumber = Date.now() % 60_000;
test.beforeEach(async ({ page }) => {
  visitorNumber++;
  const address = `10.9.${visitorNumber >> 8}.${visitorNumber & 255}`;
  await page.route(/\/sign-in(\?|$)/, (route) => (route.request().method() === "POST" ? route.continue({ headers: { ...route.request().headers(), "x-forwarded-for": address } }) : route.fallback()));
});

/**
 * A picture for the README and the guides, once the page is at rest. With E2E_SHOTS set they land in its docs/ folder,
 * ready to copy: cp "$E2E_SHOTS"/docs/*.png docs/screenshots/
 */
async function docsPicture(page: Page, name: string, { ready, at, only, height = 720 }: { ready?: Locator; at?: Locator; only?: Locator; height?: number } = {}) {
  if (!process.env.E2E_SHOTS) return;
  if (ready) await expect(ready).toBeEnabled();
  await expect(page.locator(".animate-pulse")).toHaveCount(0);
  const before = page.viewportSize()!;
  await page.setViewportSize({ width: before.width, height });
  await page.mouse.move(before.width - 2, height - 2);
  if (at) await at.evaluate((el) => el.scrollIntoView({ block: "start" }));
  else await page.evaluate(() => document.querySelectorAll("main, main *").forEach((el) => void (el.scrollTop = 0)));
  // Dialogs, popups and new pages fade in.
  await page.waitForTimeout(800);
  const path = `${process.env.E2E_SHOTS}/docs/${name}.png`;
  await (only ? only.screenshot({ path }) : page.screenshot({ path }));
  await page.setViewportSize(before);
}

async function createAndSend(page: Page, name: string, expectPeople: string) {
  await page.goto("/campaigns");
  await page.getByRole("button", { name: "New campaign" }).first().click();
  await page.getByRole("dialog", { name: "New campaign" }).getByPlaceholder("Winter tea letter").fill(name);
  await page.getByRole("button", { name: "Create and edit" }).click();
  await page.waitForURL(/\/campaigns\/[^/]+\/edit$/);

  // Step 1: subject and audience
  await expect(page.getByRole("button", { name: "1 Setup" })).toHaveAttribute("aria-current", "step");
  await page.getByRole("textbox", { name: "Subject", exact: true }).fill("New teas for {{first_name|there}}");
  await expect(page.getByText(`${expectPeople} people will get this`)).toBeVisible();
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/campaign-step-setup.png`, fullPage: true });
  await page.getByRole("button", { name: "Next: design" }).click();

  // Step 2: the email itself
  await addBlock(page, "Heading");
  await page.getByLabel("Heading", { exact: true }).last().fill("Winter teas are here");
  await addBlock(page, "Text");
  await page.getByLabel("Text", { exact: true }).last().fill("Hello {{first_name|there}}, three new teas arrived this week.");
  await addBlock(page, "Button");
  await page.getByLabel("Button label").last().fill("See the teas");
  await page.getByLabel("Button link").last().fill("https://shop.example.com/teas");

  // A personal field goes where the owner last wrote, and takes nothing else back
  await page.getByLabel("Button label").fill("See the teas");
  await page.getByLabel("Button link").fill("https://shop.example.com/teas?x=1");
  await page.getByRole("button", { name: "Insert personal field" }).click();
  await page.getByRole("button", { name: /^First name/ }).click();
  await expect(page.getByLabel("Button label")).toHaveValue("See the teas{{first_name|there}}");
  await expect(page.getByLabel("Button link")).toHaveValue("https://shop.example.com/teas?x=1");
  await page.getByLabel("Button label").fill("See the teas");
  await page.getByLabel("Button link").fill("https://shop.example.com/teas");

  // Drag the button above the heading, undo that, and format a word
  const button = page.locator('[data-block="button"]');
  const heading = page.locator('[data-block="heading"]');
  const top = async (l: typeof button) => (await l.boundingBox())!.y;
  expect(await top(button)).toBeGreaterThan(await top(heading));
  await page.getByRole("button", { name: "Drag button block" }).scrollIntoViewIfNeeded();
  const from = (await page.getByRole("button", { name: "Drag button block" }).boundingBox())!;
  const to = (await heading.boundingBox())!;
  await page.mouse.move(from.x + 8, from.y + 8);
  await page.mouse.down();
  await page.mouse.move(to.x + 60, to.y + 30, { steps: 8 });
  await page.mouse.move(to.x + 60, to.y + 4, { steps: 4 });
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/email-drag.png` });
  await page.mouse.up();
  await expect.poll(async () => (await top(button)) < (await top(heading))).toBe(true);
  // For 50 ms after a drop, the drag library swallows clicks. No person is that fast.
  await page.waitForTimeout(150);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.poll(async () => (await top(button)) > (await top(heading))).toBe(true);
  await docsPicture(page, "email-editor", { ready: page.getByText("Saved", { exact: true }) });

  // Step 3: check, then send
  await page.getByRole("button", { name: "Next: review and send" }).click();
  const check = page.getByRole("region", { name: "Check" });
  await expect(check.getByText("New teas for {{first_name|there}}")).toBeVisible();
  await expect(check.getByText(/^\d+ blocks$/)).toBeVisible();
  const send = page.getByRole("region", { name: "Send" }).getByRole("button", { name: `Send to ${expectPeople} people` });
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/campaign-step-review.png`, fullPage: true });
  await expect(send).toBeEnabled();
  await send.click();
  await page.waitForURL(/\/campaigns\/[^/]+$/);
  try {
    await expect(page.getByText("Sent", { exact: true }).first()).toBeVisible({ timeout: 6 * 60_000 });
  } catch (e) {
    console.error(`Campaign did not finish. The server got ${smtp.messages.length} emails. The page says:\n${await page.locator("main").innerText()}`);
    throw e;
  }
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
  // The services reached over HTTPS each say where to send their bounce reports
  await page.getByRole("button", { name: "Edit" }).click();
  await provider.getByText("Postmark", { exact: true }).click();
  await expect(provider.getByText(/\/api\/webhooks\/mail\/postmark\/[\w-]{32}$/)).toBeVisible();
  await provider.getByRole("button", { name: "Cancel" }).click();
  // Saved with a server that does not answer, then a save that is refused: what was typed since is not thrown away by one Escape
  await page.getByRole("button", { name: "Edit" }).click();
  await provider.getByRole("spinbutton", { name: "Port" }).fill("1");
  await provider.getByRole("button", { name: "Save", exact: true }).click();
  await expect(provider.getByText(/Saved, but the check of these details failed/)).toBeVisible({ timeout: 30_000 });
  await provider.getByRole("spinbutton", { name: "Port" }).fill(String(smtp.port));
  await provider.getByLabel("From address").fill("hello@example");
  await provider.getByRole("button", { name: "Save", exact: true }).click();
  await expect(provider.getByRole("alert").filter({ hasText: "from address" })).toBeVisible();
  await provider.getByLabel("From address").press("Escape");
  await expect(page.getByText("Close without saving?")).toBeVisible();
  await page.keyboard.press("Escape");
  await provider.getByLabel("From address").fill("hello@example.com");
  await provider.getByRole("button", { name: "Save", exact: true }).click();
  await expect(provider).toHaveCount(0);
  // A sending domain is checked as soon as it is added
  await page.getByRole("button", { name: "Add a domain" }).click();
  const addDomain = page.getByRole("dialog", { name: "Add a sending domain" });
  await addDomain.getByLabel("Domain", { exact: true }).fill("Mail.Inboxmill.test");
  await addDomain.getByRole("button", { name: "Add and check" }).click();
  await expect(page.getByRole("button", { name: "Remove mail.inboxmill.test" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Your from address uses example.com")).toBeVisible();

  // The business name and address that go under every email
  await page.getByRole("button", { name: "Change the brand" }).click();
  const brand = page.getByRole("dialog", { name: "Brand" });
  // One Escape closes only the box on top, and the focus goes back to what opened it
  const chooseLogo = brand.getByRole("button", { name: "Choose a logo" });
  await chooseLogo.click();
  const picker = page.getByRole("dialog", { name: "Choose a file" });
  await expect(picker).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await expect(brand).toBeVisible();
  await expect(chooseLogo).toBeFocused();
  await brand.getByLabel("Business name and address").fill("Tea Shop\n1 Main Street, Dublin");
  await brand.getByRole("button", { name: "Save" }).click();
  await expect(brand).toHaveCount(0);
  await expect(page.getByText("Used in every email you design here.")).toBeVisible();

  // Import 1,000 contacts
  await page.goto("/audience/import");
  // On a busy machine the page can be there before it listens: then the file is chosen again.
  await expect(async () => {
    await page.locator('input[type="file"]').setInputFiles([]);
    await page.locator('input[type="file"]').setInputFiles({ name: "contacts.csv", mimeType: "text/csv", buffer: Buffer.from(makeContactsCsv(1000)) });
    await expect(page.getByText("These people agreed to receive email from me.")).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 60_000 });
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
  expect(clicked.headers()["location"]).toBe("https://shop.example.com/teas?utm_source=inboxmill&utm_medium=email&utm_campaign=winter-tea-letter");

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

test("an agent prepares a campaign and the owner approves the send", async ({ page }) => {
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.locator("form button").last().click();
  await page.waitForURL((u) => u.pathname === "/");

  // The owner makes a key for the agent
  await page.goto("/settings");
  await page.getByRole("button", { name: "Create a key" }).click();
  const create = page.getByRole("dialog", { name: "Create an agent key" });
  await create.getByPlaceholder("Janus").fill("Test agent");
  await create.getByRole("button", { name: "Create key" }).click();
  const made = page.getByRole("dialog", { name: "New agent key" });
  const secret = await made.getByRole("textbox", { name: "Key", exact: true }).inputValue();
  expect(secret).toMatch(/^imk_/);
  await made.getByRole("button", { name: "Done" }).click();
  await expect(page.getByText("Test agent")).toBeVisible();

  // The agent connects from outside, writes a campaign and asks for a send
  const agent = new Client({ name: "e2e-agent", version: "1.0.0" });
  await agent.connect(new StreamableHTTPClientTransport(new URL(`${E2E.env.APP_URL}/api/mcp`), { requestInit: { headers: { Authorization: `Bearer ${secret}` } } }));
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = (await agent.callTool({ name, arguments: args })) as { isError?: boolean; content: { text?: string }[] };
    const text = r.content.map((c) => c.text ?? "").join("");
    expect(r.isError, text).toBeFalsy();
    return JSON.parse(text);
  };
  // The agent asks to change two connections; nothing changes until the owner decides
  await call("request_connection_change", { kind: "mail_provider", values: { type: "smtp", host: "127.0.0.1", port: smtp.port, from_name: "Tea Shop", from_email: "hello@example.com", rate_per_second: 150 } });
  await call("request_connection_change", { kind: "text_messages", values: { account_sid: "AC" + "0".repeat(32), auth_token: "made-up-token-for-the-test", sms_sender: "+15005550006" } });
  await page.goto("/");
  await page.getByText("2 connection changes wait for your approval").click();
  await page.waitForURL((u) => u.pathname === "/settings");
  await expect(page.getByText("150 emails per second")).toHaveCount(0);
  await expect(page.getByText("made-up-token-for-the-test")).toHaveCount(0);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/settings-requests.png`, fullPage: true });
  await page.getByRole("listitem").filter({ hasText: "Twilio account" }).getByRole("button", { name: "Review" }).click();
  const review = page.getByRole("dialog", { name: "Connection request" });
  await review.getByLabel(/Reason/).fill("Not this account");
  await review.getByRole("button", { name: "Decline" }).click();
  await expect(page.getByText("Twilio not connected")).toBeVisible();
  await page.getByRole("listitem").filter({ hasText: "SMTP server" }).getByRole("button", { name: "Review" }).click();
  await expect(review).toContainText("up to 150 emails a second");
  await docsPicture(page, "settings-request-review", { ready: review.getByRole("button", { name: "Approve and save" }) });
  await review.getByRole("button", { name: "Approve and save" }).click();
  await expect(page.getByText("Waiting for your approval")).toHaveCount(0);
  const asks = (await call("list_connection_requests", {})).requests as { kind: string; status: string; reason?: string }[];
  expect(asks.find((r) => r.kind === "text_messages")).toMatchObject({ status: "declined", reason: "Not this account" });
  expect(asks.find((r) => r.kind === "mail_provider")).toMatchObject({ status: "approved" });

  // The send below goes through the provider the owner just approved
  const before = smtp.messages.length;
  const { id } = await call("create_campaign", { name: "Agent letter" });
  await call("update_campaign", { id, subject: "From your agent", blocks: [{ type: "heading", text: "Written by an agent" }, { type: "text", text: "Hello {{first_name|there}}." }] });
  const asked = await call("request_send", { id, note: "Weekly letter" });
  expect(asked).toMatchObject({ status: "awaiting_approval", recipients: 999 });
  expect(smtp.messages).toHaveLength(before);

  // The owner is told, looks at it, and approves
  await page.goto("/");
  await page.getByText("1 campaign waits for your approval").click();
  await page.getByRole("link", { name: "Agent letter" }).first().click();
  await page.waitForURL(new RegExp(`/campaigns/${id}$`));
  await expect(page.getByText("Weekly letter")).toBeVisible();
  expect(smtp.messages).toHaveLength(before);
  await page.getByRole("button", { name: "Approve and send to 999 people" }).click();
  await expect(page.getByText("Sent", { exact: true }).first()).toBeVisible({ timeout: 6 * 60_000 });
  expect(smtp.messages).toHaveLength(before + 999);
  expect(smtp.messages.at(-1)!.html).toContain("Written by an agent");
  expect((await call("get_campaign", { id })).status).toBe("sent");
  await agent.close();

  // What the agent did is on record
  await page.goto("/settings");
  await page.getByRole("button", { name: "Activity" }).click();
  const activity = page.getByRole("dialog", { name: "Agent activity" });
  await expect(activity.getByRole("cell", { name: "request_send", exact: true })).toBeVisible();
  await expect(activity.getByRole("cell", { name: "create_campaign", exact: true })).toBeVisible();
});

test("a shop visitor signs up through a popup, confirms by email, and their visit is on record", async ({ page, browser }) => {
  const shots = process.env.E2E_SHOTS;
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.locator("form button").last().click();
  await page.waitForURL((u) => u.pathname === "/");

  // The owner makes a popup and puts it live. A dialog takes the focus to its first field, and gives it back when it closes
  await page.goto("/forms");
  const opener = page.getByRole("button", { name: "New form" });
  await opener.click();
  const create = page.getByRole("dialog", { name: "New form" });
  await expect(create.getByPlaceholder("Welcome popup")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(create).toHaveCount(0);
  await expect(opener).toBeFocused();
  await opener.click();
  await create.getByPlaceholder("Welcome popup").fill("Welcome popup");
  await create.getByRole("button", { name: "Create and edit" }).click();
  await page.waitForURL(/\/forms\/[0-9a-f-]{36}$/);
  await page.getByLabel("Heading", { exact: true }).fill("Tea news, twice a month");
  await page.getByLabel("Seconds", { exact: true }).fill("1");
  await page.getByLabel("Tags to add").fill("popup");
  await expect(page.frameLocator('iframe[title="Form preview"]').getByRole("heading", { name: "Tea news, twice a month" })).toBeVisible();
  await docsPicture(page, "form-editor");
  await page.getByRole("button", { name: "Go live" }).click();
  await expect(page.getByText("Live", { exact: true })).toBeVisible();

  // A shop page on another address that carries the script
  const shop: Server = createServer((req, res) => {
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end(
      `<!doctype html><html><head><title>Sencha - Tea Shop</title>` +
        `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","sku":"tea-1","name":"Sencha","offers":{"@type":"Offer","price":"12.50"}}</script>` +
        `</head><body><h1>Sencha</h1><p style="height:1500px">A green tea.</p>` +
        `<script async src="${E2E.env.APP_URL}/s.js"${req.url?.startsWith("/plain") ? "" : ' data-consent="granted"'}></script></body></html>`,
    );
  });
  await new Promise<void>((r) => shop.listen(0, "127.0.0.1", r));
  const shopUrl = `http://127.0.0.1:${(shop.address() as AddressInfo).port}/teas/sencha?utm=1`;
  const before = smtp.messages.length;
  try {
    // The owner names the shop: activity is recorded only from sites on this list
    const shopHost = new URL(shopUrl).host;
    await page.goto("/forms");
    await page.getByRole("button", { name: "Add to your site" }).click();
    const install = page.getByRole("dialog", { name: "Add to your site" });
    await install.getByLabel("Site address").fill(`http://${shopHost}/teas`);
    await install.getByRole("button", { name: "Add site" }).click();
    await expect(install.getByRole("button", { name: `Remove ${shopHost}` })).toBeVisible();
    if (shots) await page.screenshot({ path: `${shots}/install-dialog.png`, fullPage: true });

    // The same setup is reachable from Settings
    await page.goto("/settings");
    const sitePanel = page.locator("#site");
    await expect(sitePanel.getByText(`One script on ${shopHost}`)).toBeVisible();
    await sitePanel.getByRole("button", { name: "Set up site tracking" }).click();
    const fromSettings = page.getByRole("dialog", { name: "Add to your site" });
    await expect(fromSettings.getByRole("button", { name: `Remove ${shopHost}` })).toBeVisible();
    await fromSettings.getByRole("button", { name: "Close" }).click();

    // A visitor who has not agreed to cookies sees the form, but nothing about them is stored or sent
    const quietCtx = await browser.newContext();
    const quiet = await quietCtx.newPage();
    const sent: string[] = [];
    quiet.on("request", (r) => sent.push(r.url()));
    await quiet.goto(shopUrl.replace("/teas/sencha", "/plain"));
    await expect(quiet.getByRole("dialog", { name: "Tea news, twice a month" })).toBeVisible();
    await quiet.waitForTimeout(500);
    expect(sent.filter((u) => u.includes("/api/site/events"))).toEqual([]);
    expect((await quietCtx.cookies()).map((c) => c.name)).toEqual([]);
    await quietCtx.close();

    const ctx = await browser.newContext();
    const visitor = await ctx.newPage();
    const errors: string[] = [];
    visitor.on("pageerror", (e) => errors.push(e.message));
    await visitor.goto(shopUrl);
    const popup = visitor.getByRole("dialog", { name: "Tea news, twice a month" });
    await expect(popup).toBeVisible();
    await docsPicture(visitor, "shop-popup");
    await popup.getByRole("button", { name: "Subscribe" }).click();
    await expect(popup.getByRole("alert")).toHaveText("Enter a valid email address.");
    await popup.getByLabel("Email address").fill("visitor@example.com");
    await popup.getByRole("button", { name: "Subscribe" }).click();
    await expect(popup.getByRole("status")).toHaveText("Thank you. Check your inbox to confirm.");
    expect(errors).toEqual([]);

    // The confirmation email, and the button on the page it leads to
    await expect.poll(() => smtp.messages.length).toBe(before + 1);
    const mail = smtp.messages.at(-1)!;
    expect(mail.to).toBe("visitor@example.com");
    const link = mail.html.match(/href="([^"]+\/c\/[^"]+)"/)![1];
    await visitor.goto(link);
    await visitor.getByRole("button", { name: "Yes, subscribe me" }).click();
    await expect(visitor.getByRole("heading", { name: "You are subscribed." })).toBeVisible();

    // It does not come back for someone who signed up
    await visitor.goto(shopUrl);
    await visitor.waitForTimeout(2500);
    await expect(visitor.getByRole("dialog")).toHaveCount(0);
    await ctx.close();
  } finally {
    await new Promise((r) => shop.close(r));
  }

  // The owner sees the person, the tag and what they looked at
  await page.goto("/audience?q=visitor%40example.com");
  await page.getByRole("link", { name: "visitor@example.com" }).first().click();
  await expect(page.getByText("Subscribed", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Viewed a product: Sencha").first()).toBeVisible();
  await expect(page.getByText("Signed up through a form")).toBeVisible();
  await expect(page.getByText("Form: Welcome popup")).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/contact-activity.png`, fullPage: true });
  await page.goto("/forms");
  const row = page.getByRole("row", { name: /Welcome popup/ });
  await expect(row).toContainText("Live");
  await expect(row.getByRole("cell").nth(3)).toHaveText("1");
  if (shots) await page.screenshot({ path: `${shots}/forms-list.png`, fullPage: true });
});

test("without a shop the owner sees a plain newsletter app", async ({ page }) => {
  const shots = process.env.E2E_SHOTS;
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.locator("form button").last().click();
  await page.waitForURL((u) => u.pathname === "/");

  const nav = page.getByRole("navigation", { name: "Main" }).first();
  await expect(nav.getByRole("link", { name: "Audience", exact: true })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Reviews" })).toHaveCount(0);

  await page.goto("/flows");
  await page.getByRole("button", { name: "Ready-made flows" }).first().click();
  const ready = page.getByRole("dialog", { name: "Ready-made flows" });
  await expect(ready.getByText("Flows for orders, carts and wish lists show up here once you connect a shop in Settings.")).toBeVisible();
  await expect(ready.getByRole("button", { name: "Use “Welcome”" })).toBeVisible();
  await expect(ready.getByRole("button", { name: "Use “Something left in the cart”" })).toHaveCount(0);
  if (shots) await page.screenshot({ path: `${shots}/flows-ready-plain.png` });
  await ready.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "New flow" }).first().click();
  const starts = page.getByRole("dialog", { name: "New flow" }).getByLabel("Starts when");
  await expect(starts.getByRole("option", { name: "Someone subscribes" })).toHaveCount(1);
  await expect(starts.getByRole("option", { name: "Someone places an order" })).toHaveCount(0);

  await page.goto("/reports");
  await expect(page.getByRole("heading", { name: "Email", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Where sales come from" })).toHaveCount(0);
});

test("the owner builds an email from a design, adds between blocks, drops in a picture and uses the keys", async ({ page }) => {
  const shots = process.env.E2E_SHOTS;
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (c) => c.type() === "error" && !/Failed to load resource/.test(c.text()) && problems.push(c.text()));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.locator("form button").last().click();
  await page.waitForURL((u) => u.pathname === "/");

  await page.goto("/campaigns");
  await page.getByRole("button", { name: "New campaign" }).first().click();
  await page.getByRole("dialog", { name: "New campaign" }).getByPlaceholder("Winter tea letter").fill("Built by hand");
  await page.getByRole("button", { name: "Create and edit" }).click();
  await page.waitForURL(/\/campaigns\/[^/]+\/edit$/);
  await page.getByRole("textbox", { name: "Subject", exact: true }).fill("Built by hand");
  await page.getByRole("button", { name: "Next: design" }).click();
  const list = page.getByRole("region", { name: "Add a block" });
  await expect(list.getByRole("button", { name: "Product", exact: true })).toHaveCount(0);
  if (shots) await page.screenshot({ path: `${shots}/vb-blocks.png` });

  // A design, chosen by its picture
  await page.getByRole("button", { name: "Templates" }).click();
  const designs = page.getByRole("dialog", { name: "Templates" });
  await expect(designs.getByRole("button", { name: "Use Monthly news" })).toBeVisible();
  // The dialog covers the screen; the box you see is inside it.
  await docsPicture(page, "email-designs", { only: designs.locator("> div") });
  await designs.getByRole("button", { name: "Use Announcement" }).click();
  await page.getByRole("button", { name: "Use", exact: true }).click();
  const blocks = page.locator("[data-place=root] > [data-block]");
  const kinds = () => blocks.evaluateAll((l) => l.map((b) => (b as HTMLElement).dataset.block));
  await expect.poll(kinds).toEqual(["image", "heading", "text", "button"]);
  // Its picture is still empty, and the email is saved all the same
  await expect(page.getByRole("status").filter({ hasText: /^Saved$/ })).toBeVisible();

  // Between two blocks
  await blocks.nth(1).hover();
  await page.getByRole("button", { name: "Add a block here" }).nth(2).click();
  if (shots) await page.screenshot({ path: `${shots}/vb-between.png` });
  await page.locator("[data-choices]").getByRole("button", { name: "Divider", exact: true }).click();
  await expect.poll(kinds).toEqual(["image", "heading", "divider", "text", "button"]);

  // The keys: copy, move, delete. Writing is left alone until Escape
  await page.keyboard.press("ControlOrMeta+d");
  await expect.poll(kinds).toEqual(["image", "heading", "divider", "divider", "text", "button"]);
  await page.keyboard.press("Alt+ArrowUp");
  await page.keyboard.press("Alt+ArrowUp");
  await expect.poll(kinds).toEqual(["image", "divider", "heading", "divider", "text", "button"]);
  await page.keyboard.press("Delete");
  await expect.poll(kinds).toEqual(["image", "heading", "divider", "text", "button"]);
  await blocks.nth(1).click();
  const title = page.getByLabel("Heading", { exact: true });
  await expect(title).toBeFocused();
  await page.keyboard.press("End");
  await page.keyboard.press("Backspace");
  await expect(title).toHaveValue("We have something ne");
  await page.keyboard.type("w");
  await page.getByLabel("Size").selectOption("s");
  await expect(title).toHaveCSS("font-size", "20px");
  await title.click();
  await page.keyboard.press("Escape");
  await expect(blocks.nth(1)).toHaveAttribute("data-chosen", "true");
  await page.keyboard.press("Escape");
  await expect(blocks.nth(1)).not.toHaveAttribute("data-chosen", "true");

  // A picture from the computer fills the empty one, and a second goes where it is let go
  await dropPicture(page, blocks.nth(0), 0.5);
  await expect(blocks.nth(0).locator("img")).toBeVisible();
  await dropPicture(page, blocks.nth(3), 0.9);
  await expect.poll(kinds).toEqual(["image", "heading", "divider", "text", "image", "button"]);

  // A ready section lands after the chosen block, one side wider
  await blocks.nth(2).click({ position: { x: 5, y: 5 } });
  await addBlock(page, "Event details");
  await expect.poll(kinds).toEqual(["image", "heading", "divider", "columns", "button", "text", "image", "button"]);
  await page.getByLabel("Widths").selectOption("left");
  if (shots) await page.screenshot({ path: `${shots}/vb-built.png`, fullPage: true });
  await page.getByRole("button", { name: "Undo" }).click();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.poll(kinds).toEqual(["image", "heading", "divider", "text", "image", "button"]);
  // The chosen block is gone, so the list of blocks is back
  await expect(list).toBeVisible();

  // On a phone the panel comes up only when asked for, also after Undo took its block away
  await page.setViewportSize({ width: 390, height: 844 });
  const sheet = page.locator("[data-edit-sheet]");
  await blocks.nth(2).click({ position: { x: 5, y: 5 } });
  await blocks.nth(2).getByRole("button", { name: "Copy block" }).click();
  await page.getByRole("button", { name: "Edit this block" }).click();
  await expect(sheet).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(sheet).toHaveCount(0);
  await blocks.nth(2).click({ position: { x: 5, y: 5 } });
  await expect(page.getByRole("button", { name: "Edit this block" })).toBeVisible();
  await expect(sheet).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(kinds).toEqual(["image", "heading", "divider", "text", "image", "button"]);

  // The check says what is left to do
  await expect(page.getByRole("status").filter({ hasText: /^Saved$/ })).toBeVisible();
  await page.getByRole("button", { name: "Next: review and send" }).click();
  await expect(page.getByText("1 button still leads to example.com. Put your own address there.")).toBeVisible();
  expect(problems).toEqual([]);
});

test("the owner connects a shop, sees a contact's orders and filters on them", async ({ page }) => {
  const shots = process.env.E2E_SHOTS;
  const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 19);
  const woo = await startFakeWoo({
    products: [wooProduct(1, { name: "Sencha" }), wooProduct(2, { name: "Teapot" })],
    orders: [
      wooOrder(1, "visitor@example.com", { date_created_gmt: day(2), date_modified_gmt: day(2) }),
      wooOrder(2, "visitor@example.com", { date_created_gmt: day(1), date_modified_gmt: day(1), status: "refunded" }),
      wooOrder(3, "nobody@example.com", { date_created_gmt: day(1), date_modified_gmt: day(1) }),
    ],
  });
  try {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(OWNER.email);
    await page.getByLabel("Password").fill(OWNER.password);
    await page.locator("form button").last().click();
    await page.waitForURL((u) => u.pathname === "/");

    await page.goto("/settings");
    await page.getByRole("button", { name: "Connect a shop" }).click();
    const dialog = page.getByRole("dialog", { name: "Connect a shop" });
    await dialog.getByLabel("Shop address").fill(woo.url);
    await dialog.getByLabel("Consumer key").fill(WOO_KEY);
    await dialog.getByLabel("Consumer secret").fill("wrong");
    await dialog.getByRole("button", { name: "Connect" }).click();
    await expect(dialog.getByRole("alert")).toHaveText("The shop refused these keys. Check the consumer key and secret.");
    await dialog.getByLabel("Consumer secret").fill(WOO_SECRET);
    await dialog.getByRole("button", { name: "Connect" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText(woo.url)).toBeVisible();
    await page.getByRole("button", { name: "Update now" }).click();
    await expect(page.getByText(/2 products, 3 orders/)).toBeVisible();
    await docsPicture(page, "settings-shop", { ready: page.getByRole("button", { name: "Update now" }), at: page.locator("#shop"), height: 760 });

    // The visitor from the popup bought something: it is on their page, and the refunded order does not count
    await page.goto("/audience?q=visitor%40example.com");
    await page.getByRole("link", { name: "visitor@example.com" }).first().click();
    await expect(page.getByText("Order 1001")).toBeVisible();
    await expect(page.getByText(/1 order, €25\.00 spent/)).toBeVisible();
    await expect(page.getByText("Refunded")).toBeVisible();
    if (shots) await page.screenshot({ path: `${shots}/contact-orders.png`, fullPage: true });

    // A filter on orders
    await page.goto("/audience?tab=filters");
    await page.getByRole("button", { name: "New filter" }).click();
    const editor = page.getByRole("dialog", { name: "Saved filter" });
    await editor.getByPlaceholder("VIP customers in Ireland").fill("Buyers");
    await editor.getByRole("button", { name: "Add condition" }).click();
    await editor.getByLabel("Condition type").selectOption("orders");
    await expect(editor.getByText(/^1 subscribed contact matches$/)).toBeVisible();
    await editor.getByLabel("Condition type").selectOption("bought");
    await editor.getByLabel("Product").selectOption({ label: "Sencha" });
    if (shots) await page.screenshot({ path: `${shots}/filter-orders.png` });
    await editor.getByRole("button", { name: "Save filter" }).click();
    await expect(editor).toHaveCount(0);
    await expect(page.getByText("Buyers").first()).toBeVisible();

    await page.goto("/");
    const sales = page.getByRole("tab", { name: /^Sales from Inboxmill/ });
    await expect(sales).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("img", { name: "Sales from Inboxmill per day" })).toBeVisible();
    if (shots) await page.screenshot({ path: `${shots}/home.png`, fullPage: true });
    // A figure is also the switch of the chart, by mouse and by keyboard
    await page.getByRole("tab", { name: /^Emails sent/ }).click();
    await expect(page.getByRole("img", { name: "Emails sent per day" })).toBeVisible();
    if (shots) await page.screenshot({ path: `${shots}/home-sent.png` });
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("tab", { name: /^Subscribers/ })).toBeFocused();
    await expect(page.getByRole("img", { name: "Subscribers per day" })).toBeVisible();
    if (shots) {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.screenshot({ path: `${shots}/home-phone.png`, fullPage: true });
      await page.setViewportSize({ width: 1280, height: 720 });
    }
    await expect(page.getByText("Preview", { exact: true })).toHaveCount(0);
    await page.getByRole("link", { name: "7 days" }).click();
    await page.waitForURL(/days=7$/);
    await expect(page.getByRole("link", { name: "7 days" })).toHaveAttribute("aria-current", "page");
  } finally {
    await woo.stop();
  }
});

test("the owner builds a flow, a tagged person gets its email, and phone consent is recorded", async ({ page }) => {
  test.setTimeout(5 * 60_000);
  const shots = process.env.E2E_SHOTS;
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.locator("form button").last().click();
  await page.waitForURL((u) => u.pathname === "/");

  // A flow that starts on a tag
  await page.goto("/flows");
  await page.getByRole("button", { name: "New flow" }).first().click();
  const create = page.getByRole("dialog", { name: "New flow" });
  await create.getByLabel("Name").fill("Welcome");
  await create.getByLabel("Starts when").selectOption("tag_added");
  await create.getByLabel("Tag", { exact: true }).fill("welcome");
  await create.getByRole("button", { name: "Create flow" }).click();
  await page.waitForURL(/\/flows\/[0-9a-f-]{36}$/);
  const flowUrl = page.url();

  // It cannot go live empty
  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByText("Add at least one step.")).toBeVisible();

  // One email step, written in the email editor
  await page.getByRole("button", { name: "Add a step" }).click();
  const step = page.getByRole("dialog", { name: "Add a step" });
  await step.getByText("Email", { exact: true }).click();
  await step.getByRole("button", { name: "Add step" }).click();
  await expect(step).toHaveCount(0);
  await page.getByRole("link", { name: "Write the email" }).click();
  await page.waitForURL(/\/campaigns\/[^/]+\/edit$/);
  await expect(page.getByText(/belongs to the flow/)).toBeVisible();
  await expect(page.getByRole("button", { name: "3 Review", exact: true })).toBeVisible();
  await page.getByRole("textbox", { name: "Subject", exact: true }).fill("Welcome aboard");
  await page.getByRole("button", { name: "Next: design" }).click();
  await addBlock(page, "Text");
  await page.getByLabel("Text", { exact: true }).last().fill("Good to have you with us.");
  await expect(page.getByRole("status").filter({ hasText: /^Saved$/ })).toBeVisible();
  await page.getByRole("link", { name: "Back to the flow", exact: true }).last().click();
  await page.waitForURL(flowUrl);
  await expect(page.getByText("Welcome aboard")).toBeVisible();

  // A text step too: nobody agreed to SMS, so it is skipped without harm
  await page.getByRole("button", { name: "Add a step" }).click();
  await step.getByText("SMS", { exact: true }).click();
  await step.getByRole("textbox", { name: "Message" }).fill("Welcome! Reply STOP to opt out.");
  await expect(step.getByText(/No SMS sender is set up/)).toBeVisible();
  await step.getByRole("button", { name: "Add step" }).click();
  await expect(step).toHaveCount(0);
  await docsPicture(page, "flow-editor", { ready: page.getByRole("button", { name: "Turn on" }), height: 900 });

  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByText("Live", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add a step" })).toHaveCount(0);

  // The visitor from the popup gets the tag, and with it the flow's email
  const before = smtp.messages.length;
  await page.goto("/audience?q=visitor%40example.com");
  await page.getByRole("link", { name: "visitor@example.com" }).first().click();
  await page.locator('input[name="tags"]').fill("popup, welcome");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await expect.poll(() => smtp.messages.slice(before).filter((m) => m.subject === "Welcome aboard").map((m) => m.to), { timeout: 3 * 60_000, intervals: [2000] }).toEqual(["visitor@example.com"]);

  // Phone and consent, in a dialog
  await page.reload();
  await expect(page.getByRole("link", { name: "Welcome", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Change", exact: true }).click();
  const phone = page.getByRole("dialog", { name: "Phone and consent" });
  await phone.getByLabel("Phone number, with country code").fill("086 123");
  await phone.getByRole("button", { name: "Save" }).click();
  await expect(phone.getByRole("alert")).toContainText("country code");
  await phone.getByLabel("Phone number, with country code").fill("+353 86 123 4567");
  await phone.getByLabel(/agreed to get SMS/).check();
  await phone.getByRole("button", { name: "Save" }).click();
  await expect(phone).toHaveCount(0);
  await expect(page.getByText("+353861234567")).toBeVisible();
  await expect(page.getByText(/^Agreed /)).toHaveCount(1);
  if (shots) await page.screenshot({ path: `${shots}/contact-channels.png`, fullPage: true });

  // The flow shows what it did
  await page.goto(flowUrl);
  await expect(page.getByText("1 sent")).toBeVisible();
  await page.goto("/flows");
  await expect(page.getByRole("row", { name: /Welcome/ })).toContainText("1 email, 1 SMS");
  if (shots) await page.screenshot({ path: `${shots}/flows-list.png`, fullPage: true });

  // Settings: the channels panel and its dialogs
  await page.goto("/settings");
  await page.getByRole("button", { name: "Connect Twilio" }).click();
  const tw = page.getByRole("dialog", { name: "Text messages" });
  await docsPicture(page, "settings-twilio", { ready: tw.getByRole("button", { name: "Save" }) });
  await tw.getByLabel("Account SID").fill("nope");
  await tw.getByLabel("Auth token").fill("x");
  await tw.getByRole("button", { name: "Save" }).click();
  await expect(tw.getByRole("alert")).toContainText("starts with AC");
  await tw.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Change time zone" }).click();
  const quiet = page.getByRole("dialog", { name: "Quiet hours" });
  await quiet.getByLabel("Time zone").selectOption("Europe/Dublin");
  await quiet.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText(/Europe\/Dublin time/)).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/settings-channels.png`, fullPage: true });
});

test("the owner reads the report and talks to Janus inside the app", async ({ page }) => {
  const { standInJanus } = await import("../tests/helpers/janus");
  const janus = await standInJanus();
  const shots = process.env.E2E_SHOTS;
  try {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(OWNER.email);
    await page.getByLabel("Password").fill(OWNER.password);
    await page.locator("form button").last().click();
    await page.waitForURL((u) => u.pathname === "/");

    // Reports shows real numbers from the earlier legs, for 30 and 90 days
    await page.goto("/reports");
    await expect(page.getByRole("heading", { name: "Reports" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "What worked best" })).toBeVisible();
    await expect(page.getByRole("table").getByRole("link").first()).toBeVisible();
    await page.getByRole("link", { name: "90 days" }).click();
    await expect(page.getByText(/last 90 days/)).toBeVisible();
    await docsPicture(page, "reports", { at: page.getByRole("heading", { name: "Reports" }), height: 900 });

    // Before Janus is connected the chat says so and takes no message
    await page.goto("/janus");
    await expect(page.getByText("Janus is not connected yet.")).toBeVisible();
    await expect(page.getByLabel("Message to Janus")).toBeDisabled();

    // Connect it in Settings, in a dialog
    await page.goto("/settings");
    await page.getByRole("button", { name: "Connect Janus" }).click();
    const dialog = page.getByRole("dialog", { name: "Janus" });
    await dialog.getByLabel("Where Janus runs").fill("nowhere");
    await dialog.getByLabel("Key of Janus's API").fill("e2e-janus-key");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog.getByRole("alert")).toContainText("address");
    await dialog.getByLabel("Where Janus runs").fill(janus.url);
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText(janus.url)).toBeVisible();
    if (shots) await page.screenshot({ path: `${shots}/settings-janus.png`, fullPage: true });

    // Talk to it
    await page.goto("/janus");
    janus.script.push({ chunks: ["Your last campaign ", "reached 3 people."] });
    await page.getByLabel("Message to Janus").fill("How did my last campaign do?");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByRole("log")).toContainText("Your last campaign reached 3 people.");
    expect(janus.requests[0].headers.authorization).toBe("Bearer e2e-janus-key");
    await docsPicture(page, "janus-chat");

    // The conversation is still there after a reload, and a refusal reads as a plain sentence
    await page.reload();
    await expect(page.getByRole("log")).toContainText("How did my last campaign do?");
    janus.script.push({ status: 401 });
    await page.getByLabel("Message to Janus").fill("And the one before?");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("log").getByRole("alert")).toContainText("did not accept the key");

    await page.getByRole("button", { name: "New chat" }).click();
    await expect(page.getByRole("log")).not.toContainText("reached 3 people");

    // Janus fills in a filter from a sentence; the owner reads it, adds to it and saves it
    await page.goto("/audience?tab=filters");
    await page.getByRole("button", { name: "New filter" }).click();
    const editor = page.getByRole("dialog", { name: "Saved filter" });
    janus.script.push({ chunks: [JSON.stringify({ version: 1, match: "all", conditions: [{ type: "did", what: "order", op: "at_least", count: 1, where: [{ property: "total", op: "at_least", value: "20" }] }] })] });
    await editor.getByLabel("Describe who you want").fill("People with an order of 20 or more");
    await editor.getByRole("button", { name: "Fill in the conditions" }).click();
    await expect(editor.getByText("Done. Check the conditions below before you save.")).toBeVisible();
    await expect(editor.getByLabel("Condition type")).toHaveValue("did");
    await expect(editor.getByLabel("Detail value")).toHaveValue("20");
    await expect(editor.getByText(/^1 subscribed contact matches$/)).toBeVisible();
    if (shots) await page.screenshot({ path: `${shots}/filter-from-words.png` });
    await editor.getByPlaceholder("VIP customers in Ireland").fill("Order of 20 or more");
    await editor.getByRole("button", { name: "Save filter" }).click();
    await expect(editor).toHaveCount(0);

    // A filter inside another one, which then cannot be deleted
    await page.getByRole("button", { name: "New filter" }).click();
    await editor.getByPlaceholder("VIP customers in Ireland").fill("Inside another");
    await editor.getByRole("button", { name: "Add condition" }).click();
    await editor.getByLabel("Condition type").selectOption("segment");
    await editor.getByLabel("Other saved filter").selectOption({ label: "Order of 20 or more" });
    await expect(editor.getByText(/^1 subscribed contact matches$/)).toBeVisible();
    await editor.getByRole("button", { name: "Save filter" }).click();
    await expect(editor).toHaveCount(0);
    await expect(page.getByText('are in the segment "Order of 20 or more"')).toBeVisible();
    if (shots) await page.screenshot({ path: `${shots}/filters-growth.png`, fullPage: true });
    await page.getByRole("row", { name: /^Order of 20 or more/ }).getByRole("button", { name: "Edit" }).click();
    await editor.getByRole("button", { name: "Delete filter" }).click();
    await expect(editor.getByRole("alert")).toContainText("Inside another");
    await editor.getByRole("button", { name: "Close" }).click();

    // One filter: what it asks, and how it grows
    await page.getByRole("link", { name: "Order of 20 or more" }).first().click();
    await expect(page.getByRole("heading", { name: "Order of 20 or more" })).toBeVisible();
    await expect(page.getByText("placed an order: at least 1 time, where total is at least 20")).toBeVisible();
    if (shots) await page.screenshot({ path: `${shots}/filter-growth.png`, fullPage: true });

    // Subjects for an email, from its words; choosing one fills both boxes
    await page.goto("/campaigns");
    await page.getByRole("button", { name: "New campaign" }).first().click();
    await page.getByRole("dialog", { name: "New campaign" }).getByPlaceholder("Winter tea letter").fill("Ideas wanted");
    await page.getByRole("button", { name: "Create and edit" }).click();
    await page.waitForURL(/\/campaigns\/[^/]+\/edit$/);
    janus.script.push({ chunks: [JSON.stringify([{ subject: "Fresh leaves, {{first_name|friend}}", preview: "Three teas from this spring" }, { subject: "Spring in a cup", preview: "Picked in April" }])] });
    await page.getByRole("button", { name: "Suggest with Janus" }).click();
    await expect(page.getByRole("list", { name: "Ideas from Janus" }).getByRole("button")).toHaveCount(2);
    if (shots) await page.screenshot({ path: `${shots}/a6-ideas.png`, fullPage: true });
    await page.getByRole("button", { name: /^Spring in a cup/ }).click();
    await expect(page.getByRole("textbox", { name: "Subject", exact: true })).toHaveValue("Spring in a cup");
    await expect(page.getByRole("textbox", { name: /^Preview text/ })).toHaveValue("Picked in April");
  } finally {
    await janus.close();
  }
});

test("the owner connects Zernio, posts to a channel, and approves an agent's post", async ({ page }) => {
  const { startFakeZernio, zAccount, ZERNIO_KEY } = await import("../tests/helpers/zernio");
  const z = await startFakeZernio(Number(new URL(E2E.env.ZERNIO_API_BASE).port));
  const shots = process.env.E2E_SHOTS;
  const shot = (name: string) => (shots ? page.screenshot({ path: `${shots}/${name}.png`, fullPage: true }) : null);
  try {
    z.state.accounts = [zAccount("a-x", "twitter"), zAccount("a-fb", "facebook")];
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(OWNER.email);
    await page.getByLabel("Password").fill(OWNER.password);
    await page.locator("form button").last().click();
    await page.waitForURL((u) => u.pathname === "/");

    // Connect Zernio from the Social page
    await page.goto("/social");
    await page.getByRole("link", { name: "Open Settings" }).click();
    await page.getByRole("button", { name: "Connect Zernio" }).click();
    const dialog = page.getByRole("dialog", { name: "Zernio" });
    await dialog.getByLabel("API key").fill("sk_not_the_key");
    await dialog.getByRole("button", { name: "Connect" }).click();
    await expect(dialog.getByRole("alert")).toContainText("refused");
    await dialog.getByLabel("API key").fill(ZERNIO_KEY);
    await dialog.getByRole("button", { name: "Connect" }).click();
    await expect(dialog).toHaveCount(0);
    await page.goto("/social");
    await page.getByRole("button", { name: "Check again" }).click();
    await expect(page.getByText("Shop on twitter")).toBeVisible();

    // A picture goes into the library, and shows there
    await page.goto("/media");
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
    // On a slow machine the page is drawn before it listens: a file put in too early goes unnoticed.
    await expect(async () => {
      await page.locator('input[type="file"]').first().setInputFiles({ name: "tea.png", mimeType: "image/png", buffer: png });
      await expect(page.getByText("tea.png").first()).toBeVisible({ timeout: 10_000 });
    }).toPass({ timeout: 60_000 });

    // Write a post: too long for X until it has a text of its own there
    await page.goto("/social");
    await page.getByRole("link", { name: "New post" }).click();
    await page.getByRole("checkbox", { name: /^X / }).check();
    await page.getByRole("checkbox", { name: /^Facebook / }).check();
    await page.getByLabel("Text", { exact: true }).fill("Our new winter tea is here. ".repeat(12));
    await expect(page.getByText(/X: the text is \d+ characters too long/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Post now" })).toBeDisabled();
    await page.getByRole("button", { name: "Use a different text here" }).last().click();
    await page.getByLabel(/^Text for X/).fill("Winter tea is here.");
    await shot("social-compose");
    await page.getByRole("button", { name: "Post now" }).click();
    await page.waitForURL(/\/social\/[0-9a-f-]{36}$/);
    await expect(async () => {
      await page.reload();
      await expect(page.getByText("Published", { exact: true }).first()).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 3 * 60_000 });
    await expect(page.getByRole("link", { name: "See it on X" })).toBeVisible();
    expect(z.state.posts.map((p) => p.body.content).sort()).toEqual(["Our new winter tea is here. ".repeat(12).trim(), "Winter tea is here."]);
    await shot("social-post");

    // One for later shows in the calendar and can be taken back
    await page.goto("/social/compose");
    await page.getByRole("checkbox", { name: /^X / }).check();
    await page.getByLabel("Text", { exact: true }).fill("See you soon");
    await page.getByRole("radio", { name: "Later" }).check();
    await page.getByRole("button", { name: "Schedule" }).click();
    await page.waitForURL(/\/social\/[0-9a-f-]{36}$/);
    await page.goto("/social/calendar");
    await docsPicture(page, "social-calendar");
    await page.getByRole("link", { name: /See you soon/ }).click();
    await page.getByRole("button", { name: "Take back to change it" }).click();
    await page.waitForURL(/\/social\/compose\?id=/);

    // An agent writes one and asks; the owner sees it and approves
    await page.goto("/settings");
    await page.getByRole("button", { name: "Create a key" }).click();
    const create = page.getByRole("dialog", { name: "Create an agent key" });
    await create.getByPlaceholder("Janus").fill("Social agent");
    await create.getByRole("button", { name: "Create key" }).click();
    const made = page.getByRole("dialog", { name: "New agent key" });
    const secret = await made.getByRole("textbox", { name: "Key", exact: true }).inputValue();
    await made.getByRole("button", { name: "Done" }).click();
    const agent = new Client({ name: "e2e-agent", version: "1.0.0" });
    await agent.connect(new StreamableHTTPClientTransport(new URL(`${E2E.env.APP_URL}/api/mcp`), { requestInit: { headers: { Authorization: `Bearer ${secret}` } } }));
    const call = async (name: string, args: Record<string, unknown>) => {
      const r = (await agent.callTool({ name, arguments: args })) as { isError?: boolean; content: { text?: string }[] };
      const text = r.content.map((c) => c.text ?? "").join("");
      expect(r.isError, text).toBeFalsy();
      return JSON.parse(text);
    };
    const channels = (await call("list_social_channels", {})) as { channel_id: string; platform: string }[];
    const post = await call("create_social_post", { text: "Written by an agent", channels: [{ channel_id: channels.find((c) => c.platform === "facebook")!.channel_id }] });
    await call("request_social_post", { post_id: post.id, note: "Ready for today" });
    await agent.close();
    const before = z.state.posts.length;
    await page.goto("/");
    await page.getByText("1 social post waits for your approval").click();
    await page.getByRole("link", { name: /Written by an agent/ }).click();
    await expect(page.getByText("Ready for today")).toBeVisible();
    await shot("social-approval");
    expect(z.state.posts).toHaveLength(before);
    await page.getByRole("button", { name: "Approve and post now" }).click();
    await expect(async () => {
      await page.reload();
      await expect(page.getByText("Published", { exact: true }).first()).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 3 * 60_000 });
    expect(z.state.posts.at(-1)!.body.content).toBe("Written by an agent");

    // Boost it: Meta checks first, and money is spent only after the second, explicit yes
    const none = { body: { data: [], pagination: { nextCursor: null } } };
    Object.assign(z.state.routes, {
      "GET /ad-accounts": { body: { data: [{ id: "ad1", name: "Main ads", currency: "EUR", platform: "facebook" }], pagination: { nextCursor: null } } },
      "POST /ad-accounts/ad1/boosts/validations": { body: { nodes: [] } },
      "POST /ad-accounts/ad1/boosts": { status: 202, body: { id: "job1" } },
      "GET /jobs/job1": { body: { status: "processing" } },
      "GET /comments/posts": none,
      "GET /conversations": { body: { data: [{ id: "conv1", accountId: "a-fb", participantName: "Bo Reader", lastMessage: "Do you ship to Spain?", updatedTime: new Date().toISOString(), unreadCount: 1 }], pagination: { nextCursor: null } } },
      "GET /conversations/conv1/messages": { body: { data: [{ id: "1", direction: "incoming", message: "Do you ship to Spain?" }] } },
      "GET /reviews": none,
      "GET /mentions": none,
      "GET /metrics/posts": none,
      "GET /metrics/accounts": none,
      "POST /messages": { body: { conversationId: "conv1" } },
    });
    const spends = () => z.requests.filter((r) => r.method === "POST" && r.path === "/ad-accounts/ad1/boosts");
    await page.reload();
    await page.getByRole("button", { name: "Boost" }).click();
    const boost = page.getByRole("dialog", { name: "Boost this post" });
    await boost.getByLabel("Link", { exact: true }).fill("https://shop.example.com");
    await boost.getByLabel(/^Countries/).fill("IE, DE");
    await boost.getByLabel(/^Business that pays/).fill("Tea Shop Ltd");
    await boost.getByRole("button", { name: "Check with Meta" }).click();
    await expect(page.getByRole("button", { name: /Start and spend up to/ })).toBeVisible();
    await docsPicture(page, "social-boost");
    expect(spends()).toHaveLength(0);
    await page.getByRole("button", { name: /Start and spend up to/ }).click();
    await expect(page.getByText("Starting", { exact: true })).toBeVisible();
    expect(spends()).toHaveLength(1);

    // A message comes in, and the owner answers it
    await page.goto("/social/inbox");
    // On a slow machine the page is drawn before it listens, and a click that comes too early goes unnoticed.
    await expect(async () => {
      await page.getByRole("button", { name: "Check now" }).click({ timeout: 1000 });
      await expect(page.getByRole("link", { name: /Bo Reader/ })).toBeVisible({ timeout: 10_000 });
    }).toPass({ timeout: 60_000 });
    await page.getByRole("link", { name: /Bo Reader/ }).click();
    await page.getByLabel("Your answer").fill("Yes, we do.");
    await docsPicture(page, "social-inbox", { ready: page.getByRole("button", { name: "Send answer" }) });
    await page.getByRole("button", { name: "Send answer" }).click();
    await expect(page.getByText("Sent", { exact: true })).toBeVisible();
    expect(z.requests.filter((r) => r.method === "POST" && r.path === "/messages").map((r) => r.body)).toEqual([{ conversationId: "conv1", message: "Yes, we do." }]);
    await page.goto("/reports");
    await expect(page.getByRole("heading", { name: "Social" })).toBeVisible();
  } finally {
    await z.stop();
  }
});

test("the owner adds a webhook, and a key works with the REST API", async ({ page }) => {
  const shots = process.env.E2E_SHOTS;
  const got: { headers: Record<string, unknown>; body: { type: string; data: Record<string, unknown> } }[] = [];
  const receiver: Server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      got.push({ headers: req.headers, body: JSON.parse(raw) });
      res.writeHead(200).end("ok");
    });
  });
  await new Promise<void>((r) => receiver.listen(0, "127.0.0.1", r));
  const hook = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`;
  try {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(OWNER.email);
    await page.getByLabel("Password").fill(OWNER.password);
    await page.locator("form button").last().click();
    await page.waitForURL((u) => u.pathname === "/");
    await page.goto("/settings");
    const panel = page.locator("#webhooks");
    await panel.getByRole("button", { name: "Add a webhook" }).click();
    const add = page.getByRole("dialog", { name: "Add a webhook" });
    await add.getByRole("textbox", { name: /^Address/ }).fill(hook);
    await add.getByRole("checkbox", { name: /contact\.unsubscribed/ }).check();
    await add.getByRole("button", { name: "Add webhook" }).click();
    const added = page.getByRole("dialog", { name: "Webhook added" });
    const secret = await added.getByRole("textbox", { name: "Signing secret" }).inputValue();
    expect(secret).toMatch(/^whsec_/);
    await added.getByRole("button", { name: "Done" }).click();
    await panel.getByRole("button", { name: `Open webhook ${hook}` }).click();
    const details = page.getByRole("dialog", { name: "Webhook", exact: true });
    await details.getByRole("button", { name: "Send a test" }).click();
    await expect.poll(() => got.map((g) => g.body.type), { timeout: 60_000 }).toContain("ping");
    expect(String(got[0].headers["inboxmill-signature"])).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    // Pause and start again without closing the dialog
    await details.getByRole("button", { name: "Pause" }).click();
    await details.getByRole("button", { name: "Start again" }).click();
    await expect(details.getByRole("button", { name: "Pause" })).toBeVisible();
    await details.getByRole("button", { name: "Close" }).click();
    if (shots) await page.screenshot({ path: `${shots}/settings-webhooks.png`, fullPage: true });

    // A key from the same Settings page works with the REST API
    await page.locator("#agents").getByRole("button", { name: "Create a key" }).click();
    const create = page.getByRole("dialog", { name: "Create an agent key" });
    await create.getByPlaceholder("Janus").fill("Shop system");
    await create.getByRole("button", { name: "Create key" }).click();
    const made = page.getByRole("dialog", { name: "New agent key" });
    const key = await made.getByRole("textbox", { name: "Key", exact: true }).inputValue();
    await made.getByRole("button", { name: "Done" }).click();
    const api = (path: string, init: RequestInit = {}) =>
      fetch(`${E2E.env.APP_URL}/api/v1${path}`, { ...init, headers: { authorization: `Bearer ${key}`, "content-type": "application/json", ...(init.headers ?? {}) } });
    const added2 = await api("/contacts", { method: "POST", body: JSON.stringify({ email: "api-person@example.com", first_name: "Api", consent: true }) });
    expect(added2.status).toBe(200);
    const { contact } = await added2.json();
    expect((await api("/events", { method: "POST", body: JSON.stringify({ email: "api-person@example.com", name: "Started trial" }) })).status).toBe(200);
    expect((await api(`/contacts/${contact.id}/unsubscribe`, { method: "POST" })).status).toBe(200);
    await expect.poll(() => got.filter((g) => g.body.type === "contact.unsubscribed").length, { timeout: 60_000 }).toBe(1);
    expect((await fetch(`${E2E.env.APP_URL}/api/v1/openapi.json`)).status).toBe(200);
  } finally {
    receiver.close();
  }
});

test("the owner adds a topic, exports contacts, and sends an SMS campaign", async ({ page }) => {
  const { startFakeTwilio, TWILIO_SID, TWILIO_TOKEN } = await import("../tests/helpers/twilio");
  const twilio = await startFakeTwilio(Number(new URL(E2E.env.TWILIO_API_BASE).port));
  const shots = process.env.E2E_SHOTS;
  try {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(OWNER.email);
    await page.getByLabel("Password").fill(OWNER.password);
    await page.locator("form button").last().click();
    await page.waitForURL((u) => u.pathname === "/");

    // A topic people can say no to
    await page.goto("/audience?tab=topics");
    await page.getByRole("button", { name: "New topic" }).click();
    const topic = page.getByRole("dialog", { name: "New topic" });
    await topic.getByLabel("Name").fill("Offers");
    await topic.getByLabel("What it is about").fill("Sales, about twice a month");
    await topic.getByRole("button", { name: "Add topic" }).click();
    await expect(topic).toHaveCount(0);
    await expect(page.getByText("Offers", { exact: true })).toBeVisible();
    if (shots) await page.screenshot({ path: `${shots}/audience-topics.png`, fullPage: true });

    // Every contact as a CSV file
    await page.goto("/audience");
    const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Export CSV" }).click()]);
    expect(file.suggestedFilename()).toMatch(/^contacts-\d{4}-\d\d-\d\d\.csv$/);
    const { readFile } = await import("node:fs/promises");
    const csv = await readFile((await file.path())!, "utf8");
    expect(csv.split("\r\n")[0]).toMatch(/^email,first_name,last_name,status,phone,sms_consent,whatsapp_consent,tags,created_at/);
    expect(csv).toContain("visitor@example.com");

    // Twilio, and a time zone where it is daytime now, so the text is not held for the morning
    const zone = ["Europe/Dublin", "America/New_York", "America/Los_Angeles", "Asia/Tokyo", "Pacific/Auckland", "Asia/Kolkata"].find((z) => {
      const h = Number(new Intl.DateTimeFormat("en-GB", { timeZone: z, hour: "2-digit", hourCycle: "h23" }).format(new Date()));
      return h >= 9 && h < 20;
    })!;
    await page.goto("/settings");
    await page.getByRole("button", { name: "Connect Twilio" }).click();
    const tw = page.getByRole("dialog", { name: "Text messages" });
    await tw.getByLabel("Account SID").fill(TWILIO_SID);
    await tw.getByLabel("Auth token").fill(TWILIO_TOKEN);
    await tw.getByLabel("SMS sender number").fill("+15005550006");
    await tw.getByRole("button", { name: "Save" }).click();
    await expect(tw).toHaveCount(0);
    await page.getByRole("button", { name: "Change time zone" }).click();
    const quiet = page.getByRole("dialog", { name: "Quiet hours" });
    await quiet.getByLabel("Time zone").selectOption(zone);
    await quiet.getByRole("button", { name: "Save" }).click();
    await expect(quiet).toHaveCount(0);

    // An SMS campaign: setup, message, review, test, send
    await page.goto("/campaigns");
    await page.getByRole("button", { name: "New campaign" }).first().click();
    const create = page.getByRole("dialog", { name: "New campaign" });
    await create.getByPlaceholder("Winter tea letter").fill("Flash sale text");
    await create.getByLabel("SMS").check();
    await create.getByRole("button", { name: "Create and edit" }).click();
    await page.waitForURL(/\/campaigns\/[^/]+\/edit$/);
    await expect(page.getByRole("textbox", { name: "Subject", exact: true })).toHaveCount(0);
    await expect(page.getByText("1 person will get this")).toBeVisible();
    await page.getByRole("button", { name: "Next: message" }).click();
    await page.getByRole("textbox", { name: "Message" }).fill("Hi {{first_name|there}}, 20% off teas today. Reply STOP to opt out.");
    await expect(page.getByText(/sent as 1 part/)).toBeVisible();
    await page.getByRole("button", { name: "Next: review and send" }).click();
    await expect(page.getByText("Hi Alex, 20% off teas today.", { exact: false })).toBeVisible();
    await page.getByLabel("Send a test to").fill("+353 86 999 9999");
    await page.getByRole("button", { name: "Send a test" }).click();
    await expect(page.getByText("Test sent to +353869999999.")).toBeVisible();
    if (shots) await page.screenshot({ path: `${shots}/campaign-sms-review.png`, fullPage: true });
    const send = page.getByRole("region", { name: "Send" }).getByRole("button", { name: "Send to 1 person" });
    await expect(send).toBeEnabled();
    await send.click();
    await page.waitForURL(/\/campaigns\/[^/]+$/);
    await expect.poll(() => twilio.state.messages.map((m) => m.To), { timeout: 3 * 60_000, intervals: [2000] }).toContain("+353861234567");
    const sent = twilio.state.messages.find((m) => m.To === "+353861234567")!;
    expect(sent.Body).toMatch(/^Hi .+, 20% off teas today\. Reply STOP to opt out\.$/);
    expect(sent.Body).not.toContain("{{");
  } finally {
    await twilio.stop();
  }
});

test("the owner builds an abandoned-cart flow with a yes and a no branch, and a discount code", async ({ page }) => {
  test.setTimeout(4 * 60_000);
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.locator("form button").last().click();
  await page.waitForURL((u) => u.pathname === "/");

  await page.goto("/flows");
  await page.getByRole("button", { name: "New flow" }).first().click();
  const create = page.getByRole("dialog", { name: "New flow" });
  await create.getByLabel("Name").fill("Cart reminder");
  await create.getByLabel("Starts when").selectOption("cart_abandoned");
  await create.getByLabel("Hours to wait for an order").fill("3");
  await expect(create.getByText(/come back in for each new cart/)).toBeVisible();
  await create.getByRole("button", { name: "Create flow" }).click();
  await page.waitForURL(/\/flows\/[0-9a-f-]{36}$/);
  await expect(page.getByText("When someone leaves items in their cart for 3 hours")).toBeVisible();

  // A split: VIPs one way, everyone else another
  await page.getByRole("button", { name: "Add a step" }).click();
  const step = page.getByRole("dialog", { name: "Add a step" });
  await step.getByText("Split", { exact: true }).click();
  await step.getByRole("button", { name: "Add step" }).click();
  await expect(step).toHaveCount(0);
  const yes = page.getByRole("list", { name: "Step 1, yes branch" });
  const no = page.getByRole("list", { name: "Step 1, no branch" });
  await expect(yes).toBeVisible();
  await expect(no).toBeVisible();

  // A wait in the no branch, an email in the yes branch
  await no.getByRole("button", { name: "Add a step" }).click();
  const inNo = page.getByRole("dialog", { name: "Add a step" });
  await inNo.getByText("Wait", { exact: true }).click();
  await inNo.getByLabel("How long").fill("2");
  await inNo.getByRole("button", { name: "Add step" }).click();
  await expect(no.getByText("Wait 2 days")).toBeVisible();
  await yes.getByRole("button", { name: "Add a step" }).click();
  const inYes = page.getByRole("dialog", { name: "Add a step" });
  await inYes.getByText("Email", { exact: true }).click();
  await inYes.getByRole("button", { name: "Add step" }).click();
  await expect(yes.getByText("Email without a subject yet")).toBeVisible();

  // The email gets a discount code. The shop an earlier test connected is gone, so the code cannot be made yet.
  await yes.getByRole("link", { name: "Write the email" }).click();
  await page.waitForURL(/\/campaigns\/[^/]+\/edit$/);
  await page.getByLabel("Add a discount code").check();
  await expect(page.getByText(/made in your shop when you turn the flow on/)).toBeVisible();
  await page.getByRole("textbox", { name: "Subject", exact: true }).fill("Still thinking? Here is {{coupon}}");
  await expect(page.getByRole("status").filter({ hasText: /^Saved$/ })).toBeVisible();
  await page.getByRole("button", { name: "3 Review", exact: true }).click();
  await expect(page.getByText("Discount code", { exact: true })).toBeVisible();

  // Turning it on makes the code first: the shop cannot, so the flow stays off and says which step
  await page.getByRole("link", { name: "Back to the flow", exact: true }).last().click();
  await page.waitForURL(/\/flows\/[0-9a-f-]{36}$/);
  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByText(/^Step 1, yes branch, step 1: /)).toBeVisible();
  await expect(page.getByText("Draft", { exact: true })).toBeVisible();
});

test("the owner makes a back-in-stock form and flow, with products and a block chosen per person", async ({ page, browser }) => {
  const shots = process.env.E2E_SHOTS;
  test.setTimeout(4 * 60_000);
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.locator("form button").last().click();
  await page.waitForURL((u) => u.pathname === "/");

  // The form, with a phone number and what people agree to by giving it
  await page.goto("/forms");
  await page.getByRole("button", { name: "New form" }).click();
  const create = page.getByRole("dialog", { name: "New form" });
  await create.getByPlaceholder("Welcome popup").fill("Back soon");
  await create.getByRole("radio", { name: /^Back in stock/ }).check();
  await create.getByRole("button", { name: "Create and edit" }).click();
  await page.waitForURL(/\/forms\/[0-9a-f-]{36}$/);
  const formId = page.url().split("/").pop()!;
  await page.getByLabel("Also ask for a phone number").check();
  await page.getByLabel("What they agree to").fill("Tea Shop may text you offers. Reply STOP to stop.");
  const preview = page.frameLocator('iframe[title="Form preview"]');
  await expect(preview.getByRole("heading", { name: "Sold out for now" })).toBeVisible();
  await expect(preview.getByText("Tea Shop may text you offers.")).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/form-back-in-stock.png`, fullPage: true });
  await page.getByRole("button", { name: "Go live" }).click();
  await expect(page.getByText("Live", { exact: true })).toBeVisible();

  // It stands on every product page, and shows itself only on the sold-out one
  const shop: Server = createServer((req, res) => {
    const sold = req.url?.startsWith("/sold");
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end(
      `<!doctype html><html><head><title>Tea</title><script type="application/ld+json">{"@type":"Product","sku":"${sold ? "tea-1" : "tea-2"}","name":"${sold ? "Sencha" : "Teapot"}","offers":[{"@type":"Offer","availability":"https://schema.org/${sold ? "OutOfStock" : "InStock"}"}]}</script></head>` +
        `<body><h1>Tea</h1><div data-inboxmill-form="${formId}"></div><script async src="${E2E.env.APP_URL}/s.js" data-consent="granted"></script></body></html>`,
    );
  });
  await new Promise<void>((r) => shop.listen(0, "127.0.0.1", r));
  const ctx = await browser.newContext();
  try {
    const site = `http://127.0.0.1:${(shop.address() as AddressInfo).port}`;
    const visitor = await ctx.newPage();
    const popup = visitor.getByRole("dialog", { name: "Tea news, twice a month" });
    await visitor.goto(`${site}/here`);
    await popup.getByRole("button", { name: "Close" }).click();
    await expect(visitor.getByText("Sold out for now")).toHaveCount(0);
    await visitor.goto(`${site}/sold`);
    await expect(visitor.getByRole("heading", { name: "Sold out for now" })).toBeVisible();
    await visitor.getByLabel("Email address").fill("waiting@example.com");
    await visitor.getByLabel("Phone number (optional)").fill("0861234567");
    await visitor.getByRole("button", { name: "Tell me when it is back" }).click();
    await expect(visitor.getByRole("alert")).toHaveText(/with its country code/);
    await visitor.getByLabel("Phone number (optional)").fill("+353 86 765 4321");
    await visitor.getByRole("button", { name: "Tell me when it is back" }).click();
    await expect(visitor.getByRole("status")).toHaveText(/^Thank you\./);
  } finally {
    await ctx.close();
    await new Promise((r) => shop.close(r));
  }
  await page.goto("/audience?q=waiting%40example.com");
  await page.getByRole("link", { name: "waiting@example.com" }).first().click();
  await expect(page.getByText("+353867654321").or(page.locator('input[value="+353867654321"]')).first()).toBeVisible();

  // The flow, and its email
  await page.goto("/flows");
  await page.getByRole("button", { name: "New flow" }).first().click();
  const flow = page.getByRole("dialog", { name: "New flow" });
  await flow.getByLabel("Name").fill("It is back");
  await flow.getByLabel("Starts when").selectOption("back_in_stock");
  await flow.getByRole("button", { name: "Create flow" }).click();
  await page.waitForURL(/\/flows\/[0-9a-f-]{36}$/);
  await expect(page.getByText("When a product someone waits for is back in stock")).toBeVisible();
  await page.getByRole("button", { name: "Add a step" }).click();
  const step = page.getByRole("dialog", { name: "Add a step" });
  await step.getByText("Email", { exact: true }).click();
  await step.getByRole("button", { name: "Add step" }).click();
  await page.getByRole("link", { name: "Write the email" }).click();
  await page.waitForURL(/\/campaigns\/[^/]+\/edit$/);
  await page.getByRole("textbox", { name: "Subject", exact: true }).fill("{{product}} is back");
  await page.getByRole("button", { name: "2 Design", exact: true }).click();
  await addBlock(page, "Products for each person");
  const settings = page.getByRole("region", { name: "Products for each person settings" });
  await settings.getByLabel("Show").selectOption("subject");
  await expect(settings.getByLabel("At most")).toHaveCount(0);
  await addBlock(page, "Products for each person");
  await settings.getByLabel("At most").selectOption("2");
  await settings.getByLabel("Who gets this block").selectOption({ label: "Buyers" });
  await expect(page.getByText("Only for: Buyers")).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/email-products.png`, fullPage: true });
  await expect(page.getByRole("status").filter({ hasText: /^Saved$/ })).toBeVisible();
  await page.getByRole("button", { name: "3 Review", exact: true }).click();
  const email = page.frameLocator('iframe[title="Email preview"]');
  await expect(email.getByText("Sencha").first()).toBeVisible();
  await expect(email.getByText("Teapot").first()).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/email-products-preview.png`, fullPage: true });
  await page.getByRole("link", { name: "Back to the flow", exact: true }).last().click();
  await page.waitForURL(/\/flows\/[0-9a-f-]{36}$/);
  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByText("Live", { exact: true })).toBeVisible();
});

test("the owner sets a message limit, tests a whole email, picks each person's own time, and splits a flow by chance", async ({ page }) => {
  const shots = process.env.E2E_SHOTS;
  test.setTimeout(4 * 60_000);
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.locator("form button").last().click();
  await page.waitForURL((u) => u.pathname === "/");

  // Sending rules
  await page.goto("/settings");
  const rules = page.locator("#sending");
  await expect(rules.getByText(/^No message limit/)).toBeVisible();
  await rules.getByRole("button", { name: "Change" }).click();
  const dialog = page.getByRole("dialog", { name: "Sending rules" });
  await dialog.getByLabel("Message limit").selectOption({ label: "At most one email in 24 hours" });
  await dialog.getByLabel(/^Warm up a new sending address/).check();
  if (shots) await page.screenshot({ path: `${shots}/sending-rules.png` });
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(rules.getByText("A campaign skips people who had another email within 24 hours.")).toBeVisible();
  await expect(rules.getByText(/^Warming up, day 1 of 28/)).toBeVisible();

  // A test of the whole email: B starts as a copy of A, and each version keeps its own words
  await page.goto("/campaigns");
  await page.getByRole("button", { name: "New campaign" }).first().click();
  await page.getByRole("dialog", { name: "New campaign" }).getByPlaceholder("Winter tea letter").fill("Two letters");
  await page.getByRole("button", { name: "Create and edit" }).click();
  await page.waitForURL(/\/campaigns\/[^/]+\/edit$/);
  await page.getByRole("textbox", { name: "Subject", exact: true }).fill("Letter A");
  await page.getByLabel("A/B test", { exact: true }).check();
  await page.getByRole("textbox", { name: "Subject B", exact: true }).fill("Letter B");
  await page.getByLabel(/^Test the content too/).check();
  await page.getByRole("button", { name: "Next: design" }).click();
  const version = page.getByRole("radiogroup", { name: "Version" });
  await addBlock(page, "Heading");
  await page.getByLabel("Heading", { exact: true }).last().fill("Only in A");
  await version.getByRole("radio", { name: "Version B" }).click();
  await expect(page.locator('[data-block="heading"]')).toHaveCount(0);
  await addBlock(page, "Heading");
  await page.getByLabel("Heading", { exact: true }).last().fill("Only in B");
  if (shots) await page.screenshot({ path: `${shots}/ab-version-b.png`, fullPage: true });
  await version.getByRole("radio", { name: "Version A" }).click();
  await expect(page.locator('[data-block="heading"]')).toContainText("Only in A");

  // A picture still on its way when the owner turns to the other version, or goes on to the review, changes neither
  const slowly = async (leave: () => Promise<unknown>) => {
    let arrive = () => {};
    const held = new Promise<void>((done) => (arrive = done));
    await page.route("**/api/media?*", async (r) => (await held, await r.continue()));
    await dropPicture(page, page.locator('[data-block="heading"]'), 0.9);
    await expect(page.getByText("Adding the picture")).toBeVisible();
    await leave();
    const done = page.waitForResponse((r) => r.url().includes("/api/media?"));
    arrive();
    await (await done).finished();
    await page.waitForTimeout(500);
    await page.unroute("**/api/media?*");
  };
  await slowly(() => version.getByRole("radio", { name: "Version B" }).click());
  await expect(page.locator('[data-block="heading"]')).toContainText("Only in B");
  await expect(page.locator('[data-block="image"]')).toHaveCount(0);
  await slowly(() => page.getByRole("button", { name: "Next: review and send" }).click());
  await page.getByRole("button", { name: "Back: design" }).click();
  await expect(page.locator('[data-block="heading"]')).toContainText("Only in A");
  await expect(page.locator('[data-block="image"]')).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: /^Saved$/ })).toBeVisible();
  await page.getByRole("button", { name: "Next: review and send" }).click();
  const email = page.frameLocator('iframe[title="Email preview"]');
  await expect(email.getByText("Only in A")).toBeVisible();
  await version.getByRole("radio", { name: "Version B" }).click();
  await expect(email.getByText("Only in B")).toBeVisible();
  await expect(page.getByText(/^B: Letter B, with its own content\./)).toBeVisible();

  // Each person's own time does not go with a test; without the test it does
  const send = page.getByRole("region", { name: "Send" });
  await send.getByLabel("Each person gets it").selectOption("zone");
  await expect(send.getByText(/^An A\/B test needs everyone at the same moment/)).toBeVisible();
  await send.getByLabel(/^Hour/).selectOption("9");
  await expect(send.getByLabel("Also send to people who had another email within 24 hours")).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/campaign-timing.png`, fullPage: true });
  await expect(page.getByRole("status").filter({ hasText: /^Saved$/ })).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "3 Review and send", exact: true }).click();
  await expect(send.getByLabel("Each person gets it")).toHaveValue("zone");
  await expect(send.getByLabel(/^Hour/)).toHaveValue("9");

  // Again, for the people who did not open the first campaign of this run
  await page.goto("/campaigns");
  await page.getByRole("link", { name: "Winter tea letter", exact: true }).first().click();
  await page.getByRole("button", { name: "Send again to people who did not open" }).click();
  await page.waitForURL(/\/campaigns\/[^/]+\/edit$/);
  await expect(page.getByText(/^Goes to people who got/)).toBeVisible();
  await expect(page.getByText(/people will get this$/)).toBeVisible();

  // A flow that splits by chance
  await page.goto("/flows");
  await page.getByRole("button", { name: "New flow" }).first().click();
  const create = page.getByRole("dialog", { name: "New flow" });
  await create.getByLabel("Name").fill("Two ways");
  await create.getByRole("button", { name: "Create flow" }).click();
  await page.waitForURL(/\/flows\/[0-9a-f-]{36}$/);
  await page.getByRole("button", { name: "Add a step" }).click();
  const step = page.getByRole("dialog", { name: "Add a step" });
  await step.getByText("Split", { exact: true }).click();
  await step.getByLabel("A random share of people").check();
  await step.getByLabel("Percent in the yes branch").fill("30");
  await step.getByRole("button", { name: "Add step" }).click();
  await expect(page.getByText("At random: 30% and 70%")).toBeVisible();
  await expect(page.getByRole("list", { name: "Step 1, no branch" }).getByText("70%", { exact: true })).toBeVisible();

  // Off again, so the rest of the run sends as before
  await page.goto("/settings");
  await rules.getByRole("button", { name: "Change" }).click();
  await dialog.getByLabel("Message limit").selectOption({ label: "No limit" });
  await dialog.getByLabel(/^Warm up a new sending address/).uncheck();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(rules.getByText("No warm-up is running.")).toBeVisible();
});

test("a visitor wins on the wheel of a two-step form, and the owner tests a second version", async ({ page, browser }) => {
  const shots = process.env.E2E_SHOTS;
  test.setTimeout(4 * 60_000);
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.locator("form button").last().click();
  await page.waitForURL((u) => u.pathname === "/");

  await page.goto("/forms");
  await page.getByRole("button", { name: "New form" }).click();
  const create = page.getByRole("dialog", { name: "New form" });
  await create.getByPlaceholder("Welcome popup").fill("Spin to win");
  await create.locator("select, input[type=radio]").first().waitFor();
  if (await create.locator("select").count()) await create.locator("select").selectOption("embedded");
  else await create.locator('input[type="radio"][value="embedded"]').check();
  await create.getByRole("button", { name: "Create and edit" }).click();
  await page.waitForURL(/\/forms\/[0-9a-f-]{36}$/);
  const formId = page.url().split("/").pop()!;
  await page.getByLabel("Heading", { exact: true }).fill("Spin for a treat");
  await page.getByLabel("Also ask for the first name").check();
  await page.getByLabel(/^Ask for the email first/).check();
  await page.getByLabel(/^Let people win something/).check();
  // One prize takes it all, so the test knows what comes out
  await page.getByLabel("Code of prize 1").fill("TEA10");
  await page.getByLabel("Weight of prize 2").fill("0");
  await page.getByLabel("Weight of prize 3").fill("0");
  await page.getByLabel(/^Confirm by email/).uncheck();
  const preview = page.frameLocator('iframe[title="Form preview"]');
  await expect(preview.getByRole("heading", { name: "Spin for a treat" })).toBeVisible();
  await expect(preview.locator(".slice")).toHaveCount(3);
  if (shots) await page.screenshot({ path: `${shots}/form-wheel.png`, fullPage: true });
  await page.getByRole("button", { name: "Go live" }).click();
  await expect(page.getByText("Live", { exact: true })).toBeVisible();

  const shop: Server = createServer((req, res) => {
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end(`<!doctype html><html><head><title>Treats</title></head><body><h1>Treats</h1><div data-inboxmill-form="${formId}"></div><script async src="${E2E.env.APP_URL}/s.js"></script></body></html>`);
  });
  await new Promise<void>((r) => shop.listen(0, "127.0.0.1", r));
  try {
    const ctx = await browser.newContext();
    const visitor = await ctx.newPage();
    const answers: string[] = [];
    visitor.on("response", async (r) => {
      if (r.url().endsWith("/api/site/forms")) answers.push(await r.text());
    });
    await visitor.goto(`http://127.0.0.1:${(shop.address() as AddressInfo).port}/`);
    await expect(visitor.getByRole("heading", { name: "Spin for a treat" })).toBeVisible();
    // The page never learns the codes or the odds
    await expect.poll(() => answers.join("")).toContain("10% off");
    expect(answers.join("")).not.toContain("TEA10");
    expect(answers.join("")).not.toContain("weight");
    await visitor.getByPlaceholder("Email address").fill("winner@example.com");
    await visitor.getByRole("button", { name: "Subscribe" }).click();
    await expect(visitor.getByRole("heading", { name: "One more thing" })).toBeVisible();
    await visitor.getByPlaceholder("First name").fill("Wendy");
    await visitor.getByRole("button", { name: "Finish" }).click();
    await expect(visitor.getByText("You won: 10% off")).toBeVisible({ timeout: 15_000 });
    await expect(visitor.getByText("TEA10", { exact: true })).toBeVisible();
    if (shots) await visitor.screenshot({ path: `${shots}/form-wheel-won.png`, fullPage: true });
    await ctx.close();
  } finally {
    shop.close();
  }
  await page.goto("/audience?q=winner%40example.com");
  await expect(page.getByRole("link", { name: /Wendy/ })).toBeVisible();

  // A second version, kept apart from the first
  await page.goto(`/forms/${formId}`);
  await page.getByRole("button", { name: "Add version B" }).click();
  await page.getByLabel("Heading", { exact: true }).fill("Two versions are better");
  await expect(preview.getByRole("heading", { name: "Two versions are better" })).toBeVisible();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(/^Too early to say which is better/)).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/form-ab.png`, fullPage: true });
  await page.getByRole("radio", { name: "Version A" }).click();
  await expect(page.getByLabel("Heading", { exact: true })).toHaveValue("Spin for a treat");
  await page.getByRole("button", { name: "Keep B" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "End the test" }).click();
  await expect(page.getByRole("button", { name: "Add version B" })).toBeVisible();
  await expect(page.getByLabel("Heading", { exact: true })).toHaveValue("Two versions are better");
  await page.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByText("Paused", { exact: true })).toBeVisible();
});

test("the owner holds people back from a campaign and a flow, and reads what came of a campaign", async ({ page }) => {
  const shots = process.env.E2E_SHOTS;
  test.setTimeout(4 * 60_000);
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.locator("form button").last().click();
  await page.waitForURL((u) => u.pathname === "/");

  // The first campaign was opened and clicked by one reader: the email shows where
  await page.goto("/campaigns");
  await page.getByRole("link", { name: "Winter tea letter", exact: true }).first().click();
  await expect(page.getByRole("heading", { name: "Click map" })).toBeVisible();
  const email = page.frameLocator('iframe[title="Email preview"]');
  await expect(email.locator('a:has-text("%")').first()).toContainText("0.1%");
  await expect(page.getByRole("heading", { name: /^From sent to/ })).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/click-map.png`, fullPage: true });

  // A campaign with a tenth held back
  await page.goto("/campaigns");
  await page.getByRole("button", { name: "New campaign" }).first().click();
  await page.getByRole("dialog", { name: "New campaign" }).getByPlaceholder("Winter tea letter").fill("Held back letter");
  await page.getByRole("button", { name: "Create and edit" }).click();
  await page.waitForURL(/\/campaigns\/[^/]+\/edit$/);
  await page.getByRole("textbox", { name: "Subject", exact: true }).fill("A letter for most of you");
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await page.goto(`${page.url().split("?")[0]}?step=review`);
  const send = page.getByRole("region", { name: "Send" });
  const all = Number((await send.getByRole("button", { name: /^Send to [1-9]/ }).innerText()).replace(/\D/g, ""));
  await send.getByLabel("Hold back").selectOption("10");
  const held = Math.floor(all / 10);
  await expect(send.getByText(`${held.toLocaleString("en-IE")} more are held back to compare with`)).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/holdout-send.png`, fullPage: true });
  await send.getByRole("button", { name: `Send to ${(all - held).toLocaleString("en-IE")} people` }).click();
  await page.waitForURL(/\/campaigns\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name: "What this campaign added" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/^Too early to say\./)).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/holdout-report.png`, fullPage: true });

  // And a flow
  await page.goto("/flows");
  await page.getByRole("button", { name: "New flow" }).first().click();
  const create = page.getByRole("dialog", { name: "New flow" });
  await create.getByLabel("Name").fill("Measured");
  await create.getByRole("button", { name: "Create flow" }).click();
  await page.waitForURL(/\/flows\/[0-9a-f-]{36}$/);
  await page.getByLabel("Hold back").selectOption("20");
  await expect(page.getByRole("heading", { name: "What this flow added" })).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/holdout-flow.png`, fullPage: true });

  await page.goto("/reports");
  await expect(page.getByRole("heading", { name: /^From sent to/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Do new customers come back?" })).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/reports-cohorts.png`, fullPage: true });
});

test("the owner connects Meta ads and sends a saved filter as an ad audience", async ({ page }) => {
  const { startFakeMeta, META_TOKEN } = await import("../tests/helpers/ads");
  const meta = await startFakeMeta(Number(new URL(E2E.env.META_API_BASE).port));
  const shots = process.env.E2E_SHOTS;
  try {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(OWNER.email);
    await page.getByLabel("Password").fill(OWNER.password);
    await page.locator("form button").last().click();
    await page.waitForURL((u) => u.pathname === "/");

    // Nothing to send to yet: the page says where to connect
    await page.getByRole("link", { name: "Ad audiences" }).click();
    await expect(page.getByText(/Connect Meta ads or Google Ads/)).toBeVisible();
    await page.getByRole("link", { name: "Settings" }).last().click();
    await page.getByRole("button", { name: "Connect Meta ads" }).click();
    const dialog = page.getByRole("dialog", { name: "Meta ads" });
    await dialog.getByLabel("Ad account ID").fill("act_1234567890");
    await dialog.getByLabel("System user access token").fill("wrong");
    await dialog.getByRole("button", { name: "Connect" }).click();
    await expect(dialog.getByRole("alert")).toContainText("refused this token");
    await dialog.getByLabel("System user access token").fill(META_TOKEN);
    await dialog.getByRole("button", { name: "Connect" }).click();
    await expect(dialog).toHaveCount(0);

    // A saved filter of everyone, sent as an audience
    await page.goto("/audience?tab=filters");
    await page.getByRole("button", { name: "New filter" }).click();
    const editor = page.getByRole("dialog", { name: "Saved filter" });
    await editor.getByPlaceholder("VIP customers in Ireland").fill("Everyone for ads");
    await editor.getByRole("button", { name: "Save filter" }).click();
    await expect(editor).toHaveCount(0);

    await page.goto("/ads");
    await page.getByRole("button", { name: "New ad audience" }).click();
    const made = page.getByRole("dialog", { name: "New ad audience" });
    await made.getByLabel("Who").selectOption({ label: "Everyone for ads" });
    await made.getByLabel("Name in the ad account").fill("Newsletter readers");
    await expect(made.getByText(/subscribed (person|people) match now/)).toBeVisible();
    await made.getByRole("button", { name: "Make and send" }).click();
    await expect(made).toHaveCount(0);
    const card = page.getByRole("region", { name: "Newsletter readers" });
    await expect(card.getByText("Syncing nightly")).toBeVisible();
    // The worker sends it in the background.
    await expect(async () => {
      await page.reload();
      await expect(card.getByText(/in it, \d+ added, 0 taken out/)).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 3 * 60_000 });
    expect(meta.state.audiences.size).toBe(1);
    const [list] = [...meta.state.audiences.values()];
    expect(list.size).toBeGreaterThan(0);
    expect([...list].every((h) => /^[0-9a-f]{64}$/.test(h))).toBe(true);
    if (shots) await page.screenshot({ path: `${shots}/ad-audiences.png`, fullPage: true });

    await card.getByRole("button", { name: "Pause" }).click();
    await expect(card.getByText("Paused", { exact: true })).toBeVisible();
  } finally {
    await meta.stop();
  }
});

test("the owner invites an editor, who joins, resets a forgotten password, and is made a viewer", async ({ page, browser }) => {
  const shots = process.env.E2E_SHOTS;
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.locator("form button").last().click();
  await page.waitForURL((u) => u.pathname === "/");

  // Invite: the link is emailed and shown once
  await page.goto("/settings");
  const team = page.getByRole("region", { name: "Team" });
  await team.getByRole("button", { name: "Invite someone" }).click();
  const invite = page.getByRole("dialog", { name: "Invite someone" });
  await invite.getByLabel("Email").fill("Editor@Example.com");
  await invite.getByLabel(/^Editor/).check();
  const before = smtp.messages.length;
  await invite.getByRole("button", { name: "Invite" }).click();
  const made = page.getByRole("dialog", { name: "Invitation made" });
  await expect(made.getByText("We emailed editor@example.com a link.")).toBeVisible();
  const link = await made.getByLabel("Invitation link").inputValue();
  expect(smtp.messages.slice(before).map((m) => m.subject)).toContain("You are invited to Inboxmill");
  await made.getByRole("button", { name: "Done" }).click();
  await expect(team.getByText("Editor, invited")).toBeVisible();

  // The editor joins in their own browser
  const theirs = await browser.newContext();
  const ed = await theirs.newPage();
  await ed.goto(link);
  await expect(ed.getByLabel("Email")).toHaveValue("editor@example.com");
  await ed.getByLabel("Your name").fill("Eda Editor");
  await ed.getByLabel("Password").fill("editor-password-1");
  await ed.getByRole("button", { name: "Make my account" }).click();
  await ed.waitForURL((u) => u.pathname === "/");
  await expect(ed.getByText("Editor", { exact: true }).first()).toBeVisible();
  // The link works once
  const again = await browser.newContext();
  const other = await again.newPage();
  await other.goto(link);
  await expect(other.getByRole("heading", { name: "This invitation does not work" })).toBeVisible();
  await again.close();

  // Editors write, but settings are for the owner and admins
  await ed.goto("/settings");
  await expect(ed.getByText("Only the owner and admins change settings.")).toBeVisible();
  await expect(ed.getByRole("region", { name: "Mail provider" })).toHaveCount(0);
  await expect(ed.getByRole("region", { name: "Team" }).getByText("Eda Editor (you)")).toBeVisible();
  if (shots) await ed.screenshot({ path: `${shots}/team-editor-settings.png`, fullPage: true });

  // A forgotten password: a link by email, then sign in with the new one
  await theirs.clearCookies();
  await ed.goto("/sign-in");
  await ed.getByRole("link", { name: "Forgot your password?" }).click();
  await ed.waitForURL(/\/forgot-password$/);
  await expect(ed.getByRole("heading", { name: "Forgot your password?" })).toBeVisible();
  await ed.getByLabel("Email").fill("editor@example.com");
  const sent = smtp.messages.length;
  await ed.getByRole("button", { name: "Send the link" }).click();
  await expect(ed.getByText(/If an account uses this address, we emailed it a link/)).toBeVisible();
  await expect.poll(() => smtp.messages.slice(sent).find((m) => m.subject === "Set a new Inboxmill password")).toBeTruthy();
  const mail = smtp.messages.slice(sent).find((m) => m.subject === "Set a new Inboxmill password")!;
  expect(mail.to).toBe("editor@example.com");
  const resetUrl = mail.html.match(/href="([^"]+)"/)![1].replace(/&amp;/g, "&");
  await ed.goto(resetUrl);
  await ed.waitForURL(/\/reset-password\?/);
  await ed.getByLabel("New password").fill("a-new-editor-password");
  await ed.getByRole("button", { name: "Set the password" }).click();
  await ed.waitForURL(/\/sign-in\?reset=done/);
  await expect(ed.getByText("Your new password is set.")).toBeVisible();
  await ed.getByLabel("Email").fill("editor@example.com");
  await ed.getByLabel("Password").fill("a-new-editor-password");
  await ed.locator("form button").last().click();
  await ed.waitForURL((u) => u.pathname === "/");

  // The owner makes them a viewer; it applies at once
  await page.reload();
  await team.getByRole("button", { name: "Change Eda Editor" }).click();
  const change = page.getByRole("dialog", { name: "Change Eda Editor" });
  await change.getByLabel(/^Viewer/).check();
  await change.getByRole("button", { name: "Save role" }).click();
  await expect(change).toHaveCount(0);
  await expect(team.getByText("Viewer", { exact: true })).toBeVisible();
  await ed.reload();
  await expect(ed.getByText("You are a viewer: you can look at everything, but not change it.")).toBeVisible();

  // And the activity log says who did it
  await page.reload();
  const log = page.getByRole("region", { name: "Activity" });
  await expect(log.getByText("Invited editor@example.com as Editor")).toBeVisible();
  await expect(log.getByText("editor@example.com is now Viewer")).toBeVisible();
  await expect(log.getByText("editor@example.com set a new password")).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/team-owner-settings.png`, fullPage: true });
  await theirs.close();
});

test("the owner makes a workspace for a second brand, at its own address, with its data apart", async ({ page }) => {
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.locator("form button").last().click();
  await page.waitForURL((u) => u.pathname === "/");

  // Make it from the main workspace's settings
  await page.goto("/settings");
  const panel = page.getByRole("region", { name: "Workspaces" });
  await panel.getByRole("button", { name: "New workspace" }).click();
  const dialog = page.getByRole("dialog", { name: "New workspace" });
  await dialog.getByLabel("Name").fill("E2E Tea");
  await expect(dialog.getByLabel("Address")).toHaveValue("e2e-tea");
  await dialog.getByRole("button", { name: "Make workspace" }).click();
  const made = page.getByRole("dialog", { name: "Workspace made" });
  await expect(made.getByLabel("Its address")).toHaveValue("http://e2e-tea.localhost:3998", { timeout: 60_000 });
  await made.getByRole("button", { name: "Done" }).click();
  await expect(panel.getByRole("link", { name: "http://e2e-tea.localhost:3998" })).toBeVisible();

  // Its own address: sign in there, and it is empty
  await page.goto("http://e2e-tea.localhost:3998/audience");
  await page.waitForURL((u) => u.pathname === "/sign-in");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.locator("form button").last().click();
  await page.waitForURL((u) => u.host === "e2e-tea.localhost:3998" && u.pathname === "/");
  await page.goto("http://e2e-tea.localhost:3998/audience?q=buyer10%40example.com");
  await expect(page.getByText("buyer10@example.com")).toHaveCount(0);

  // Its settings: its own address, and its own team
  await page.goto("http://e2e-tea.localhost:3998/settings");
  await expect(page.getByRole("region", { name: "Address" }).getByLabel("Links use")).toHaveValue("http://e2e-tea.localhost:3998");
  await expect(page.getByRole("region", { name: "Team" }).getByText(OWNER.email)).toBeVisible();

  // The switcher leads back to the main workspace
  await page.getByText("E2E Tea", { exact: true }).first().click();
  await page.getByRole("link", { name: "Main workspace" }).click();
  await page.waitForURL((u) => u.host === "localhost:3998");
  await page.goto("/audience?q=buyer10%40example.com");
  await expect(page.getByText("buyer10@example.com").first()).toBeVisible();

  // A subdomain nobody has is not the main workspace
  const res = await page.goto("http://nobody.localhost:3998/sign-in");
  expect(res?.status()).toBeGreaterThanOrEqual(400);
});

test("the owner reads the app in German, and the shop's customers get Serbian", async ({ page, browser }) => {
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.locator("form button").last().click();
  await page.waitForURL((u) => u.pathname === "/");

  await page.goto("/settings");
  const panel = page.getByRole("region", { name: "Language" });
  await panel.getByRole("button", { name: "Change" }).click();
  const dialog = page.getByRole("dialog", { name: "Language" });
  await dialog.getByLabel("Your language").selectOption("de");
  await dialog.getByLabel("Your customers' language").selectOption("sr");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("navigation", { name: "Hauptmenü" }).first().getByRole("link", { name: "Kampagnen" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Einstellungen" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "de");
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/language-german.png` });

  // Someone who has not chosen gets their browser's language, here on the sign-in page.
  const visitor = await browser.newContext({ locale: "sr-RS" });
  const other = await visitor.newPage();
  await other.goto(new URL("/sign-in", page.url()).toString());
  await expect(other.locator("html")).toHaveAttribute("lang", "sr");
  // The shop's site script speaks the customer language, whatever the owner reads.
  const js = await (await other.request.get(new URL("/s.js", page.url()).toString())).text();
  expect(js).toContain('"Subscribe":"Prijavite se"');
  expect(js).toContain('"Thank you.":"Hvala."');
  await visitor.close();

  // Back as it was, for the tests that run after.
  await page.goto("/settings");
  await page.getByRole("region", { name: "Sprache" }).getByRole("button", { name: "Ändern" }).click();
  const back = page.getByRole("dialog", { name: "Sprache" });
  await back.getByLabel("Deine Sprache").selectOption("browser");
  await back.getByLabel("Sprache deiner Kunden").selectOption("en");
  await back.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
});

test("the app answers on a phone, asks in its own words, and keeps unsaved work", async ({ page }) => {
  const shots = process.env.E2E_SHOTS;
  await page.goto("/sign-in");
  await expect(page).toHaveTitle("Sign in · Inboxmill");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((u) => u.pathname === "/");
  await expect(page).toHaveTitle("Home · Inboxmill");
  // The browser's own boxes are never used, apart from the one for leaving the site.
  page.on("dialog", (d) => {
    if (d.type() !== "beforeunload") throw new Error(`The browser asked: ${d.message()}`);
    void d.accept();
  });

  // Phone: the menu holds what the side menu has, and goes away once a page is chosen
  await page.setViewportSize({ width: 390, height: 844 });
  const menu = page.getByRole("dialog", { name: "Menu" });
  await page.getByRole("button", { name: "Open the menu" }).click();
  await expect(menu.getByRole("searchbox", { name: "Search contacts" })).toBeVisible();
  await expect(menu.getByRole("button", { name: "Sign out" })).toBeVisible();
  await expect(menu.getByText("Main workspace").first()).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/phone-menu.png` });
  // On a low screen too, every page is above Settings and can be scrolled to
  await page.setViewportSize({ width: 390, height: 560 });
  await menu.getByRole("link", { name: "Janus" }).scrollIntoViewIfNeeded();
  await menu.getByRole("link", { name: "Janus" }).click({ trial: true });
  const top = async (name: string) => (await menu.getByRole("link", { name }).boundingBox())!.y;
  expect(await top("Settings")).toBeGreaterThan((await top("Janus")) + 20);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await page.getByRole("button", { name: "Open the menu" }).click();
  await menu.getByRole("link", { name: "Campaigns" }).click();
  await page.waitForURL((u) => u.pathname === "/campaigns");
  await expect(menu).toHaveCount(0);
  await expect(page).toHaveTitle("Campaigns · Inboxmill");
  await expect(page.getByRole("heading", { name: "Campaigns" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  if (shots) await page.screenshot({ path: `${shots}/phone-campaigns.png` });
  await page.getByRole("button", { name: "Open the menu" }).click();
  await menu.getByRole("searchbox", { name: "Search contacts" }).fill("buyer10@example.com");
  await page.keyboard.press("Enter");
  await page.waitForURL((u) => u.pathname === "/audience");
  await expect(page.getByText("buyer10@example.com").first()).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 720 });

  // A draft is deleted only after a yes; return pressed at once means no
  await page.goto("/campaigns");
  await page.getByRole("button", { name: "New campaign" }).first().click();
  await page.getByRole("dialog", { name: "New campaign" }).getByPlaceholder("Winter tea letter").fill("Draft to throw away");
  await page.getByRole("button", { name: "Create and edit" }).click();
  await page.waitForURL(/\/campaigns\/[^/]+\/edit$/);
  await expect(page).toHaveTitle("Draft to throw away · Inboxmill");
  await page.goto("/campaigns");
  const row = page.getByRole("row").filter({ hasText: "Draft to throw away" });
  const ask = page.getByRole("alertdialog", { name: "Delete this draft?" });
  await row.getByRole("button", { name: "Delete" }).click();
  await expect(ask).toContainText("This cannot be undone.");
  if (shots) await page.screenshot({ path: `${shots}/confirm.png` });
  await page.keyboard.press("Enter");
  await expect(ask).toHaveCount(0);
  await expect(row).toHaveCount(1);
  await row.getByRole("button", { name: "Delete" }).click();
  await ask.getByRole("button", { name: "Delete" }).click();
  await expect(row).toHaveCount(0);

  // Changes to a form are not thrown away by a click on another page
  await page.goto("/forms");
  await page.getByRole("link", { name: "Welcome popup" }).first().click();
  await page.waitForURL(/\/forms\/[^/]+$/);
  const name = page.getByLabel(/^Name/).first();
  const before = await name.inputValue();
  await name.fill(`${before} 2`);
  await expect(page.getByText("Not saved yet")).toBeVisible();
  const leave = page.getByRole("alertdialog", { name: "Leave without saving?" });
  const side = page.getByRole("navigation", { name: "Main" });
  await side.getByRole("link", { name: "Reports" }).click();
  await leave.getByRole("button", { name: "Cancel" }).click();
  await expect(name).toHaveValue(`${before} 2`);
  await side.getByRole("link", { name: "Reports" }).click();
  await leave.getByRole("button", { name: "Leave without saving" }).click();
  await page.waitForURL((u) => u.pathname === "/reports");
  await page.goto("/forms");
  await expect(page.getByRole("link", { name: `${before} 2` })).toHaveCount(0);

  // Nor is a new time for a post
  await page.goto("/social/compose");
  await page.getByRole("radio", { name: "Later" }).check();
  await side.getByRole("link", { name: "Reports" }).click();
  await leave.getByRole("button", { name: "Leave without saving" }).click();
  await page.waitForURL((u) => u.pathname === "/reports");
});

test("the owner is told what to fix before sending, chooses what counts as a sale, and leaves out people who stopped reading", async ({ page }) => {
  const shots = process.env.E2E_SHOTS;
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((u) => u.pathname === "/");

  const brandText = async (text: string) => {
    await page.goto("/settings");
    await page.getByRole("button", { name: "Change the brand" }).click();
    const brand = page.getByRole("dialog", { name: "Brand" });
    await brand.getByLabel("Business name and address").fill(text);
    await brand.getByRole("button", { name: "Save" }).click();
    await expect(brand).toHaveCount(0);
  };
  await brandText("");

  // Without an address the review step says so, and the server refuses
  await page.goto("/campaigns");
  const opener = page.getByRole("button", { name: "New campaign" }).first();
  await opener.click();
  const create = page.getByRole("dialog", { name: "New campaign" });
  await expect(create.getByPlaceholder("Winter tea letter")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(create).toHaveCount(0);
  await expect(opener).toBeFocused();
  await opener.click();
  await create.getByPlaceholder("Winter tea letter").fill("Letter to check");
  await page.getByRole("button", { name: "Create and edit" }).click();
  await page.waitForURL(/\/campaigns\/[^/]+\/edit$/);
  const edit = page.url();
  await page.getByRole("textbox", { name: "Subject", exact: true }).fill("A letter to check");
  await page.getByRole("button", { name: "Next: design" }).click();
  await addBlock(page, "Button");
  await page.getByLabel("Button label").last().fill("Gone");
  await page.getByLabel("Button link").last().fill("http://nowhere.invalid/teas");
  await page.getByRole("button", { name: "Next: review and send" }).click();
  const look = page.getByRole("list", { name: "Worth a look" });
  await expect(look.getByText(/^Add your business name and postal address first/)).toBeVisible();
  await expect(look.getByText("You have not sent a test of this email yet.")).toBeVisible();
  await expect(look.getByText("This link leads nowhere: http://nowhere.invalid/teas")).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/check-before-sending.png`, fullPage: true });

  // With it, the warning is gone, and a test is remembered
  await brandText("Tea Shop\n1 Main Street, Dublin");
  await page.goto(edit);
  await page.getByRole("button", { name: /^3 / }).click();
  await expect(look.getByText("You have not sent a test of this email yet.")).toBeVisible();
  await expect(look.getByText(/^Add your business name/)).toHaveCount(0);
  await page.getByRole("button", { name: "Send a test", exact: true }).click();
  await expect(page.getByText(/^Last test: /)).toBeVisible();
  await expect(look.getByText("You have not sent a test of this email yet.")).toHaveCount(0);

  // What counts as a sale
  await page.goto("/settings");
  await page.getByRole("button", { name: "Change links and sales" }).click();
  const sales = page.getByRole("dialog", { name: "Links and sales" });
  await sales.getByLabel("Source").fill("two words");
  await sales.getByRole("button", { name: "Save" }).click();
  await expect(sales.getByRole("alert")).toContainText("one word each");
  await sales.getByLabel("Source").fill("teashop");
  await sales.getByLabel("Count an order after a click for").selectOption("7");
  await sales.getByLabel("And after an open for").selectOption("2");
  if (shots) await page.screenshot({ path: `${shots}/links-and-sales.png` });
  await sales.getByRole("button", { name: "Save" }).click();
  await expect(sales).toHaveCount(0);
  await expect(page.getByText("utm_source=teashop, utm_medium=email")).toBeVisible();
  await expect(page.getByText("clicked up to 7 days before, or else opened up to 2 days before")).toBeVisible();

  // The rule says how many it would leave out before it is on
  await page.getByRole("button", { name: "Change the rule for people who stopped reading" }).click();
  const rule = page.getByRole("dialog", { name: "People who stopped reading" });
  await expect(rule.getByRole("status")).toHaveText(/^0 people would be left out today/);
  if (shots) await page.screenshot({ path: `${shots}/stopped-reading.png` });
  await rule.getByRole("button", { name: "Save" }).click();
  await expect(rule).toHaveCount(0);
  await expect(page.getByText(/^Campaigns leave out people who did nothing for 6 months: 0 people/)).toBeVisible();

  // Reports: each mail service, and the days that were chosen
  await page.goto("/reports");
  const services = page.getByRole("region", { name: "How mail services treat your emails" });
  await expect(services.getByRole("row", { name: /^Others/ })).toBeVisible();
  await expect(page.getByText("within 7 days after a click")).toBeVisible();
  if (shots) await services.screenshot({ path: `${shots}/reports-delivery.png` });
});

test("the owner takes a ready-made flow, says it is about an order, and turns it on", async ({ page }) => {
  test.setTimeout(4 * 60_000);
  const shots = process.env.E2E_SHOTS;
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.locator("form button").last().click();
  await page.waitForURL((u) => u.pathname === "/");

  await page.goto("/flows");
  await page.getByRole("button", { name: "Ready-made flows" }).first().click();
  const ready = page.getByRole("dialog", { name: "Ready-made flows" });
  await expect(ready.getByRole("listitem")).toHaveCount(16);
  if (shots) await page.screenshot({ path: `${shots}/ready-flows.png` });
  await ready.getByRole("button", { name: "Use “On its way”" }).click();
  await page.waitForURL(/\/flows\/[0-9a-f-]{36}$/);
  await expect(page.getByText("When an order is on its way")).toBeVisible();

  // Its email is written, with the order in it
  await page.getByRole("link", { name: "Write the email" }).click();
  await page.waitForURL(/\/campaigns\/[^/]+\/edit$/);
  await page.getByRole("button", { name: "2 Design", exact: true }).click();
  await page.getByText("Filled in for each person when the email goes out.").click();
  await expect(page.getByRole("region", { name: "Their order settings" }).getByLabel("Show pictures")).toBeChecked();
  if (shots) await page.screenshot({ path: `${shots}/email-order.png`, fullPage: true });
  await page.getByRole("button", { name: "3 Review", exact: true }).click();
  const email = page.frameLocator('iframe[title="Email preview"]');
  await expect(email.getByText("Your order 1001 has left our shop.")).toBeVisible();
  await expect(email.getByText("Product 1")).toBeVisible();
  await expect(email.getByRole("link", { name: "Follow the parcel" })).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/email-order-preview.png`, fullPage: true });
  await page.getByRole("link", { name: "Back to the flow", exact: true }).last().click();
  await page.waitForURL(/\/flows\/[0-9a-f-]{36}$/);

  // Saying it is about an order is a choice with a question, and so is turning it on
  await expect(page.getByLabel("Hold back")).toBeVisible();
  await page.getByLabel("About an order").click();
  await page.getByRole("button", { name: "It is about their order" }).click();
  await expect(page.getByLabel("About an order")).toBeChecked();
  await expect(page.getByLabel("Hold back")).toHaveCount(0);
  await expect(page.getByText("To every customer, subscribed or not.")).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/flow-about-order.png`, fullPage: true });
  await page.getByRole("button", { name: "Turn on", exact: true }).click();
  await page.getByRole("button", { name: "Yes, turn on" }).click();
  await expect(page.getByText("Live", { exact: true })).toBeVisible();
  await expect(page.getByLabel("About an order")).toBeDisabled();
});

test("a flow tags people, waits for a click, tests two ways and shows who waits", async ({ page }) => {
  const shots = process.env.E2E_SHOTS;
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.locator("form button").last().click();
  await page.waitForURL((u) => u.pathname === "/");

  await page.goto("/flows");
  await page.getByRole("button", { name: "New flow" }).first().click();
  const create = page.getByRole("dialog", { name: "New flow" });
  await create.getByLabel("Name").fill("Tea lovers");
  await create.getByLabel("Starts when").selectOption("tag_added");
  await create.getByLabel("Tag", { exact: true }).fill("tea");
  await create.getByRole("button", { name: "Create flow" }).click();
  await page.waitForURL(/\/flows\/[0-9a-f-]{36}$/);
  const flowUrl = page.url();

  const step = page.getByRole("dialog", { name: "Add a step" });
  const add = async (kind: string, fill: () => Promise<unknown>) => {
    await page.getByRole("button", { name: "Add a step", exact: true }).last().click();
    await step.getByText(kind, { exact: true }).click();
    await fill();
    if (shots) await page.screenshot({ path: `${shots}/flow-step-${kind.toLowerCase().replaceAll(" ", "-")}.png` });
    await step.getByRole("button", { name: "Add step" }).click();
    await expect(step).toHaveCount(0);
  };
  await add("Change the contact", () => step.getByLabel("Tag", { exact: true }).fill("drinks tea"));
  await expect(page.getByText("Put the tag “drinks tea” on")).toBeVisible();
  await add("Tell the team", () => step.getByLabel("What to tell them").fill("{{first_name|Someone}} likes tea."));
  await add("Wait until they act", () => step.getByRole("combobox", { name: /^Until they/ }).selectOption("click"));
  await expect(page.getByText("Wait until they click in an email")).toBeVisible();
  await add("Wait for a time", () => step.getByLabel("Time of day", { exact: true }).fill("09:30"));
  await expect(page.getByText("Wait until 09:30")).toBeVisible();
  await add("Split", async () => {
    await step.getByLabel("A random share of people").check();
    await step.getByLabel("Pick the better branch by itself").check();
    await step.getByLabel("Better means more people who").selectOption("orders");
  });
  await expect(page.getByText("The test is running")).toBeVisible();

  // Who gets in and who leaves
  await page.getByRole("button", { name: "Change who gets in and who leaves" }).click();
  const rules = page.getByRole("dialog", { name: "Who gets in, and who leaves" });
  await rules.getByLabel("Leave as soon as they order").check();
  await rules.getByLabel("How often a person may come in").selectOption("days");
  if (shots) await page.screenshot({ path: `${shots}/flow-rules.png` });
  await rules.getByRole("button", { name: "Save", exact: true }).click();
  await expect(rules).toHaveCount(0);
  await expect(page.getByText("People leave as soon as they order.")).toBeVisible();
  await expect(page.getByText("A person comes in at most once in 30 days.")).toBeVisible();
  await expect(page.getByText("A person goes through this flow once.")).toHaveCount(0);

  await page.getByRole("button", { name: "Turn on", exact: true }).click();
  await expect(page.getByText("Live", { exact: true })).toBeVisible();

  // Someone gets the tag, is tagged by the flow, and waits for a click
  await page.goto("/audience");
  await page.locator('a[href^="/audience/"]').filter({ hasText: "@" }).first().click();
  await page.waitForURL(/\/audience\/[0-9a-f-]{36}$/);
  const contactUrl = new URL(page.url()).pathname;
  await page.locator('input[name="tags"]').fill("tea");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await expect(async () => {
    await page.goto(flowUrl);
    await expect(page.getByRole("button", { name: "Who waits at step 3" })).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 150_000 });
  if (shots) await page.screenshot({ path: `${shots}/flow-v3.png`, fullPage: true });
  await page.getByRole("button", { name: "Who waits at step 3" }).click();
  const people = page.getByRole("dialog", { name: "Step 3: waiting now" });
  await expect(people.getByRole("listitem")).toHaveCount(1);
  await expect(people.getByRole("link")).toHaveAttribute("href", contactUrl);
  if (shots) await page.screenshot({ path: `${shots}/flow-people.png` });
  await people.getByRole("button", { name: /^Take .* out of the flow$/ }).click();
  await page.getByRole("button", { name: "Take out", exact: true }).last().click();
  await expect(people.getByText("Nobody waits here now.")).toBeVisible();
});

test("the owner keeps a block for many emails, adds a countdown, a code and blog posts, and gets a draft for a new post", async ({ page }) => {
  const shots = process.env.E2E_SHOTS;
  test.setTimeout(6 * 60_000);
  const posts = ["How we pick our tea"];
  const blog = createServer((req, res) => {
    if (req.url === "/feed") return void res.setHeader("content-type", "application/rss+xml").end(`<rss version="2.0"><channel><title>Tea blog</title>${posts.map((x, i) => `<item><title>${x}</title><link>https://blog.example/${posts.length - i}</link><description>Words about tea</description></item>`).join("")}</channel></rss>`);
    res.setHeader("content-type", "text/html").end('<html><head><link rel="alternate" type="application/rss+xml" href="/feed"></head><body>Blog</body></html>');
  });
  await new Promise<void>((r) => blog.listen(0, "127.0.0.1", r));
  const address = `http://127.0.0.1:${(blog.address() as AddressInfo).port}`;
  try {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(OWNER.email);
    await page.getByLabel("Password").fill(OWNER.password);
    await page.locator("form button").last().click();
    await page.waitForURL((u) => u.pathname === "/");
    const start = async (name: string) => {
      await page.goto("/campaigns");
      await page.getByRole("button", { name: "New campaign" }).first().click();
      await page.getByRole("dialog", { name: "New campaign" }).getByPlaceholder("Winter tea letter").fill(name);
      await page.getByRole("button", { name: "Create and edit" }).click();
      await page.waitForURL(/\/campaigns\/[^/]+\/edit$/);
      await page.getByRole("textbox", { name: "Subject", exact: true }).fill(name);
      return page.url();
    };
    const saved = page.getByRole("status").filter({ hasText: /^Saved$/ });

    // A text with a personal field, shown as a label and kept as it was
    const first = await start("Tea letter one");
    await page.getByRole("button", { name: "Next: design" }).click();
    await addBlock(page, "Text");
    const words = page.getByRole("textbox", { name: "Text", exact: true });
    await words.click();
    await words.pressSequentially("Hi ");
    await page.getByRole("button", { name: "Insert personal field" }).click();
    await page.getByRole("button", { name: /^First name/ }).click();
    await words.pressSequentially(", from the Tea Shop. {{last_name}}");
    await expect(words.getByText("First name", { exact: true })).toBeVisible();
    await expect(words.getByText("Last name", { exact: true })).toBeVisible();
    await expect(words).not.toContainText("{{");
    await words.getByText("First name", { exact: true }).click();
    await page.getByLabel("When there is none, write").fill("tea lover");
    if (shots) await page.screenshot({ path: `${shots}/a6-chips.png`, fullPage: true });

    // Kept for other emails
    await page.getByRole("button", { name: "Save this block" }).click();
    await page.getByLabel("Name of the saved block").fill("Greeting");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Saved. Find it under “Saved blocks”.")).toBeVisible();
    await expect(saved).toBeVisible();

    // A second email with the saved block, and the new blocks
    await start("Tea letter two");
    await page.getByLabel("Add a discount code").check();
    await page.getByLabel(/^A code of their own for each person/).check();
    await page.getByLabel("Valid for").selectOption("3");
    if (shots) await page.screenshot({ path: `${shots}/a6-coupon.png`, fullPage: true });
    await page.getByRole("button", { name: "Next: design" }).click();
    await page.getByRole("button", { name: "Saved blocks" }).click();
    const dialog = page.getByRole("dialog", { name: "Saved blocks" });
    await expect(dialog.getByText(/in 1 draft or template/)).toBeVisible();
    if (shots) await page.screenshot({ path: `${shots}/a6-saved.png` });
    await dialog.getByRole("button", { name: "Use Greeting" }).click();
    await addBlock(page, "Discount code");
    await addBlock(page, "Countdown");
    await page.getByLabel("Counts down to").selectOption("coupon");
    await page.getByLabel("Counts down to").selectOption("hours");
    await page.getByLabel(/^Hours/).fill("24");
    if (shots) await page.screenshot({ path: `${shots}/a6-countdown.png`, fullPage: true });
    await addBlock(page, "Products for each person");
    await page.getByLabel(/^Show/).first().selectOption("newest");
    await page.getByLabel("Price up to").fill("50");
    if (shots) await page.screenshot({ path: `${shots}/a6-products.png`, fullPage: true });
    await addBlock(page, "Blog posts");
    await page.getByLabel("Address of your blog").fill(address);
    await page.getByRole("button", { name: "Find the posts" }).click();
    await expect(page.getByText("Found. The newest post: How we pick our tea")).toBeVisible();
    await expect(page.getByLabel("Address of your blog")).toHaveValue(`${address}/feed`);
    await expect(saved).toBeVisible();

    // The preview has it all, says how big it is, and can be seen dark
    await page.getByRole("button", { name: "Preview", exact: true }).click();
    const email = page.frameLocator('iframe[title="Email preview"]');
    await expect(email.getByText("How we pick our tea")).toBeVisible();
    await expect(email.getByText("SAMPLE-CODE")).toBeVisible();
    await expect(email.getByText(/^Valid until /)).toBeVisible();
    await expect(email.getByText(/Hi Alex, from the Tea Shop/)).toBeVisible();
    const clock = email.locator('img[src*="/t/d/"]');
    await expect.poll(() => clock.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(640);
    await expect(page.getByText(/KB of the 102 KB Gmail shows/)).toBeVisible();
    if (shots) await page.screenshot({ path: `${shots}/a6-preview.png`, fullPage: true });
    await page.getByRole("button", { name: "Dark", exact: true }).click();
    await expect(page.getByText(/^About how it looks in mail apps/)).toBeVisible();
    if (shots) await page.screenshot({ path: `${shots}/a6-dark.png`, fullPage: true });
    await page.getByRole("button", { name: "Back to editing" }).click();

    // Change the saved block here, and the first email follows
    await page.locator('[data-block="text"]').filter({ hasText: "Tea Shop" }).click();
    await expect(page.getByText("Saved block: Greeting")).toBeVisible();
    const copy = page.getByRole("textbox", { name: "Text", exact: true });
    await copy.click();
    await page.keyboard.press("ControlOrMeta+ArrowDown");
    await copy.pressSequentially(" See you soon.");
    await expect(page.getByText("This copy differs from the saved one.")).toBeVisible();
    if (shots) await page.screenshot({ path: `${shots}/a6-differs.png`, fullPage: true });
    await page.getByRole("button", { name: "Save to all drafts" }).click();
    await page.getByRole("button", { name: "Save to all drafts" }).last().click();
    await expect(page.getByText("Changed in every draft that uses it.")).toBeVisible();
    await expect(saved).toBeVisible();
    await page.goto(`${first}?step=design`);
    await expect(page.locator('[data-block="text"]').getByText(/See you soon\./)).toBeVisible();

    // Each new post becomes a draft; those already there do not
    await page.goto("/settings");
    await page.locator("#blog").getByRole("button").click();
    const setup = page.getByRole("dialog", { name: "Drafts for new blog posts" });
    await setup.getByLabel("Address of your blog").fill(address);
    if (shots) await page.screenshot({ path: `${shots}/a6-blog.png` });
    await setup.getByRole("button", { name: "Save" }).click();
    await expect(setup).toHaveCount(0);
    await expect(page.locator("#blog").getByText(`Each new post on ${address}/feed becomes a draft`)).toBeVisible();
    await page.locator("#blog").getByRole("button").click();
    await setup.getByRole("button", { name: "Turn off" }).click();
    await expect(page.locator("#blog").getByText(/^Inboxmill can write a draft/)).toBeVisible();
  } finally {
    blog.close();
  }
});

test("a customer reviews what they bought, the owner publishes and answers it, and the shop's page and an email show it", async ({ page, browser }) => {
  const shots = process.env.E2E_SHOTS;
  test.setTimeout(6 * 60_000);
  // The address from their email. Asking by email is tested in tests/reviews.test.ts.
  const sql = new Db({ connectionString: E2E.env.DATABASE_URL });
  await sql.connect();
  const [bought] = (await sql.query("select o.id, o.contact_id from orders o join contacts c on c.id = o.contact_id where c.email = 'visitor@example.com' and o.status = 'completed' limit 1")).rows as { id: string; contact_id: string }[];
  await sql.end();
  // The signed address is made here, so this process needs the same settings as the app.
  Object.assign(process.env, E2E.env);
  const address = reviewUrl(E2E.env.APP_URL, bought.id, bought.contact_id);

  const shop = createServer((req, res) => {
    const rated = req.url?.startsWith("/rated");
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end(
      `<!doctype html><html><head><title>Sencha - Tea Shop</title><script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@graph": [{ "@type": "Product", "@id": "https://tea.example/#sencha", sku: "tea-1", name: "Sencha", offers: { "@type": "Offer", price: "12.50" }, ...(rated ? { aggregateRating: { "@type": "AggregateRating", ratingValue: 5, reviewCount: 9 } } : {}) }] })}</script></head>` +
        `<body style="font-family:Georgia,serif;margin:40px"><h1>Sencha</h1><div data-inboxmill-stars></div><p>A green tea.</p><h2>What people say</h2><div data-inboxmill-reviews></div><div id="other" data-inboxmill-stars data-product="tea-2"></div><script async src="${E2E.env.APP_URL}/s.js"></script></body></html>`,
    );
  });
  await new Promise<void>((r) => shop.listen(0, "127.0.0.1", r));
  const shopUrl = `http://127.0.0.1:${(shop.address() as AddressInfo).port}`;
  try {
    // The customer, from the fourth star in the email
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const customer = await ctx.newPage();
    await customer.goto(`${address}x`);
    await expect(customer.getByText("This link is no longer valid.")).toBeVisible();
    await customer.goto(`${address}?p=1&stars=4`);
    const tea = customer.getByRole("listitem", { name: "Sencha" });
    await expect(tea.getByRole("radio", { name: /^4 stars/ })).toBeChecked();
    await tea.getByLabel("In a few words").fill("Fresh and green");
    await tea.getByLabel("What is good, and what is not?").fill("I drink it every morning. <script>alert(1)</script>");
    const picture = await sharp({ create: { width: 800, height: 600, channels: 3, background: "#4a7c59" } }).jpeg().toBuffer();
    await tea.locator('input[type="file"]').setInputFiles({ name: "cup.jpg", mimeType: "image/jpeg", buffer: picture });
    await expect(tea.getByRole("button", { name: "Take this picture away" })).toBeVisible();
    await tea.getByLabel("Name to show").fill("Ana P.");
    if (shots) await customer.screenshot({ path: `${shots}/a5-write.png`, fullPage: true });
    await tea.getByRole("button", { name: "Send review" }).click();
    await expect(tea.getByText("Thank you. We have your review and will read it soon.")).toBeVisible();

    // Nothing shows on the shop's page before the owner decides
    await customer.goto(shopUrl);
    await customer.waitForResponse((r) => r.url().includes("/api/site/reviews")).catch(() => {});
    await expect(customer.getByText("Fresh and green")).toHaveCount(0);

    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(OWNER.email);
    await page.getByLabel("Password").fill(OWNER.password);
    await page.locator("form button").last().click();
    await page.waitForURL((u) => u.pathname === "/");
    await page.getByRole("link", { name: "1 product review waits for your decision" }).click();
    await page.waitForURL(/\/reviews$/);
    const review = page.getByRole("listitem", { name: "Review of Sencha" });
    await expect(review.getByText("Fresh and green")).toBeVisible();
    if (shots) await page.screenshot({ path: `${shots}/a5-waiting.png`, fullPage: true });
    await expect(async () => {
      if (await review.count()) await review.getByRole("button", { name: "Publish" }).click({ timeout: 2000 });
      await expect(page.getByText("No review is waiting for you.")).toBeVisible({ timeout: 5000 });
    }).toPass();
    await page.getByRole("link", { name: /^Published/ }).click();
    await review.getByRole("button", { name: "Answer", exact: true }).click();
    await review.getByLabel("Your answer").fill("Thank you, Ana. Try it cold too.");
    await review.getByRole("button", { name: "Save answer" }).click();
    await expect(review.getByText("Thank you, Ana. Try it cold too.")).toBeVisible();
    if (shots) await page.screenshot({ path: `${shots}/a5-published.png`, fullPage: true });

    // The places for the shop's page, and the settings
    await page.getByRole("button", { name: "Show on your site" }).click();
    const places = page.getByRole("dialog", { name: "Show on your site" });
    await expect(places.getByLabel("The reviews themselves")).toHaveValue("<div data-inboxmill-reviews></div>");
    if (shots) await page.screenshot({ path: `${shots}/a5-site.png` });
    await places.getByRole("button", { name: "Close" }).click();
    await page.getByRole("button", { name: "Review settings" }).click();
    const settings = page.getByRole("dialog", { name: "Review settings" });
    await settings.getByLabel("It is published at once").check();
    if (shots) await page.screenshot({ path: `${shots}/a5-settings.png` });
    await settings.getByRole("button", { name: "Save", exact: true }).click();
    await expect(settings).toHaveCount(0);

    // The shop's page. A browser that has not seen it yet, as answers are kept for a minute.
    const fresh = await browser.newContext();
    const visitor = await fresh.newPage();
    const errors: string[] = [];
    visitor.on("pageerror", (e) => errors.push(e.message));
    visitor.on("dialog", (d) => errors.push(d.message()));
    const asked: string[] = [];
    visitor.on("request", (r) => r.url().includes("/api/site/") && asked.push(r.url()));
    await visitor.goto(`${shopUrl}/teas/sencha?email=someone`);
    await expect(visitor.getByText("Fresh and green")).toBeVisible();
    await expect(visitor.getByText("I drink it every morning. <script>alert(1)</script>")).toBeVisible();
    await expect(visitor.getByText("Thank you, Ana. Try it cold too.")).toBeVisible();
    await expect(visitor.getByRole("button", { name: /4\.0 \(1 review\)/ })).toBeVisible();
    await expect(visitor.locator("#other > *")).toHaveCount(0);
    const told = JSON.parse((await visitor.locator("script[data-inboxmill-ld]").textContent())!);
    expect(told).toMatchObject({ "@type": "Product", "@id": "https://tea.example/#sencha", name: "Sencha", aggregateRating: { ratingValue: 4, reviewCount: 1 }, review: [{ "@type": "Review", author: { name: "Ana P." }, reviewRating: { ratingValue: 4 } }] });
    expect(asked.some((u) => u.includes("someone"))).toBe(false);
    expect((await fresh.cookies()).filter((c) => c.name === "im_v")).toEqual([]);
    if (shots) await visitor.screenshot({ path: `${shots}/a5-shop.png`, fullPage: true });
    // A page that has a rating of its own keeps only that one.
    await visitor.goto(`${shopUrl}/rated`);
    await expect(visitor.getByText("Fresh and green")).toBeVisible();
    await expect(visitor.locator("script[data-inboxmill-ld]")).toHaveCount(0);
    expect(errors).toEqual([]);
    await fresh.close();
    await ctx.close();

    // In an email
    await page.goto("/campaigns");
    await page.getByRole("button", { name: "New campaign" }).first().click();
    await page.getByRole("dialog", { name: "New campaign" }).getByPlaceholder("Winter tea letter").fill("What people say");
    await page.getByRole("button", { name: "Create and edit" }).click();
    await page.waitForURL(/\/campaigns\/[^/]+\/edit$/);
    await page.getByRole("textbox", { name: "Subject", exact: true }).fill("What people say");
    await page.getByRole("button", { name: "Next: design" }).click();
    await addBlock(page, "Ask for a review");
    await addBlock(page, "Reviews");
    await page.getByRole("checkbox", { name: /Fresh and green/ }).check();
    if (shots) await page.screenshot({ path: `${shots}/a5-block.png`, fullPage: true });
    await expect(page.getByRole("status").filter({ hasText: /^Saved$/ })).toBeVisible();
    await page.getByRole("button", { name: "Preview", exact: true }).click();
    const email = page.frameLocator('iframe[title="Email preview"]');
    await expect(email.getByText("Fresh and green")).toBeVisible();
    await expect(email.locator('a[href*="stars=5"]').first()).toBeVisible();
    if (shots) await page.screenshot({ path: `${shots}/a5-email.png`, fullPage: true });
  } finally {
    shop.close();
  }
});

test("a customer keeps a wish list in the shop and opens their own page with a link and then a code", async ({ page, browser }) => {
  const shots = process.env.E2E_SHOTS;
  test.setTimeout(5 * 60_000);
  const shop = createServer((req, res) => {
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end(
      `<!doctype html><html><head><title>Sencha</title><script type="application/ld+json">${JSON.stringify({ "@type": "Product", sku: "tea-1", name: "Sencha", offers: { "@type": "Offer", price: "12.50" } })}</script></head>` +
        `<body style="font-family:Georgia,serif;margin:40px"><h1>Sencha</h1><div id="main" data-inboxmill-wish></div><p><span id="same" data-inboxmill-wish="icon" data-product="tea-1"></span></p><div id="unknown" data-inboxmill-wish data-product="no-such-thing"></div><script async src="${E2E.env.APP_URL}/s.js"></script></body></html>`,
    );
  });
  await new Promise<void>((r) => shop.listen(0, "127.0.0.1", r));
  const host = `127.0.0.1:${(shop.address() as AddressInfo).port}`;
  // Signed addresses are made here, so this process needs the same settings as the app.
  Object.assign(process.env, E2E.env);
  const sql = new Db({ connectionString: E2E.env.DATABASE_URL });
  await sql.connect();
  await sql.query("insert into sites (host) values ($1) on conflict do nothing", [host]);
  const [person] = (await sql.query("select id from contacts where email = 'visitor@example.com'")).rows as { id: string }[];
  const signed = (k: "a" | "v") => signToken({ k, s: person.id, l: Date.now().toString(36) });
  try {
    await page.goto("/account");
    await expect(page.getByText("This page is not available.")).toBeVisible();

    // The owner turns it on
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(OWNER.email);
    await page.getByLabel("Password").fill(OWNER.password);
    await page.locator("form button").last().click();
    await page.waitForURL((u) => u.pathname === "/");
    await page.goto("/settings");
    await page.getByRole("button", { name: "Change the customer page" }).click();
    const setup = page.getByRole("dialog", { name: "Customer page" });
    await expect(setup.getByLabel("The wish list button, for your product page")).toHaveValue("<div data-inboxmill-wish></div>");
    await setup.getByLabel("Customers can open their page").check();
    if (shots) await page.screenshot({ path: `${shots}/a9-settings.png` });
    await setup.getByRole("button", { name: "Save", exact: true }).click();
    await expect(setup).toHaveCount(0);
    await expect(page.locator("#customers").getByText(/^Customers see their orders/)).toBeVisible();

    // The signup popup of an earlier test is still live and opens after a second, over the button. Close it, as a person would.
    const closesPopup = (p: Page) => p.addLocatorHandler(p.getByRole("dialog", { name: "Tea news, twice a month" }), (popup) => popup.getByRole("button", { name: "Close" }).click());

    // A visitor who did not agree to cookies: the list stays in their browser
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const visitor = await ctx.newPage();
    await closesPopup(visitor);
    const errors: string[] = [];
    visitor.on("pageerror", (e) => errors.push(e.message));
    const add = visitor.locator("#main").getByRole("button", { name: "Add to wish list" });
    const added = visitor.locator("#main").getByRole("button", { name: "On your wish list" });
    // The app looks at its list of sites every half a minute.
    await expect(async () => {
      await visitor.goto(`http://${host}/`);
      await expect(add).toBeVisible({ timeout: 3000 });
    }).toPass({ timeout: 60_000 });
    await add.click();
    await expect(added).toBeVisible();
    await expect(visitor.locator("#same").getByRole("button", { name: "On your wish list" })).toBeVisible();
    await expect(visitor.locator("#unknown > *")).toHaveCount(0);
    if (shots) await visitor.screenshot({ path: `${shots}/a9-heart.png` });
    await visitor.reload();
    await expect(added).toBeVisible();
    const kept = async () => (await sql.query("select contact_id from wishlist_items")).rows as { contact_id: string | null }[];
    expect(await kept()).toEqual([]);
    expect((await ctx.cookies()).filter((c) => c.name === "im_v")).toEqual([]);
    // They agree: now the shop knows
    await visitor.evaluate(() => (window as unknown as { inboxmill: { push(c: unknown[]): void } }).inboxmill.push(["consent", true]));
    await expect.poll(kept).toEqual([{ contact_id: null }]);
    await added.click();
    await expect(add).toBeVisible();
    await expect.poll(kept).toEqual([]);
    expect(errors).toEqual([]);
    await ctx.close();

    // A known customer, from a link in an email
    const known = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const customer = await known.newPage();
    await closesPopup(customer);
    await customer.goto(`http://${host}/?_im=${signed("v")}`);
    await customer.evaluate(() => (window as unknown as { inboxmill: { push(c: unknown[]): void } }).inboxmill.push(["consent", true]));
    await expect.poll(async () => (await sql.query("select 1 from visitors v join site_events e on e.visitor_id = v.id where v.contact_id = $1 and e.url like $2", [person.id, `http://${host}%`])).rows.length).toBeGreaterThan(0);
    await customer.locator("#main").getByRole("button", { name: "Add to wish list" }).click();
    await expect.poll(kept).toEqual([{ contact_id: person.id }]);

    await customer.goto("/a/nonsense");
    await expect(customer.getByText(/^That link is no longer valid/)).toBeVisible();
    await customer.goto(`/a/${signed("a")}`);
    await customer.waitForURL(/\/account$/);
    const wishes = customer.getByRole("region", { name: "Your wish list" });
    const orders = customer.getByRole("region", { name: "Your orders" });
    await expect(wishes.getByRole("link", { name: "Sencha" })).toBeVisible();
    await expect(customer.getByText("vi…@example.com").first()).toBeVisible();
    await expect(customer.getByText("visitor@example.com")).toHaveCount(0);
    await expect(orders.getByText(/^Order /)).toHaveCount(0);
    if (shots) await customer.screenshot({ path: `${shots}/a9-link.png`, fullPage: true });

    // Their orders need a code
    const before = smtp.messages.length;
    await orders.getByRole("button", { name: "Send a code to vi…@example.com" }).click();
    const digits = orders.getByLabel("The six digits from the email");
    await expect(digits).toBeVisible();
    await expect.poll(() => smtp.messages.slice(before).filter((m) => / is your code for /.test(m.subject)).length, { timeout: 60_000 }).toBe(1);
    const mail = smtp.messages.slice(before).find((m) => / is your code for /.test(m.subject))!;
    expect(mail.to).toBe("visitor@example.com");
    const code = mail.subject.slice(0, 6);
    await digits.fill(code === "111111" ? "222222" : "111111");
    await orders.getByRole("button", { name: "Open my page" }).click();
    await expect(orders.getByText(/^That code is wrong/)).toBeVisible();
    if (shots) await customer.screenshot({ path: `${shots}/a9-code.png`, fullPage: true });
    await digits.fill(code);
    await orders.getByRole("button", { name: "Open my page" }).click();
    await expect(orders.getByText(/^Order /).first()).toBeVisible();
    await expect(customer.getByText("visitor@example.com")).toBeVisible();
    if (shots) await customer.screenshot({ path: `${shots}/a9-page.png`, fullPage: true });

    await wishes.getByRole("button", { name: "Take Sencha off the list" }).click();
    await expect(wishes.getByText(/^Nothing here yet/)).toBeVisible();
    if (shots) await customer.screenshot({ path: `${shots}/a9-empty.png`, fullPage: true });
    expect(await kept()).toEqual([]);
    await customer.getByRole("button", { name: "Sign out of this page" }).click();
    await expect(customer.getByRole("heading", { name: "See your orders and wish list" })).toBeVisible();
    expect((await known.cookies()).filter((c) => c.name === "im_hub")).toEqual([]);
    if (shots) await customer.screenshot({ path: `${shots}/a9-signin.png`, fullPage: true });
    await known.close();
  } finally {
    await sql.end();
    shop.close();
  }
});

test("the owner starts a form from a design, makes a landing page with a quiz, and a customer answers an email's question", async ({ page, browser }) => {
  const shots = process.env.E2E_SHOTS;
  test.setTimeout(6 * 60_000);
  const shop = createServer((req, res) => {
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end(
      `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sencha</title><script type="application/ld+json">${JSON.stringify({ "@type": "Product", sku: "tea-1", name: "Sencha", offers: { "@type": "Offer", price: "12.50" } })}</script></head>` +
        `<body style="font-family:Georgia,serif;margin:24px"><h1>Sencha</h1><div id="picks" data-inboxmill-picks="for_you" data-max="3"></div><div id="seen" data-inboxmill-picks="viewed"></div><div id="new" data-inboxmill-picks="newest" data-title="Just in"></div><script async src="${E2E.env.APP_URL}/s.js"></script></body></html>`,
    );
  });
  await new Promise<void>((r) => shop.listen(0, "127.0.0.1", r));
  const host = `127.0.0.1:${(shop.address() as AddressInfo).port}`;
  Object.assign(process.env, E2E.env);
  const sql = new Db({ connectionString: E2E.env.DATABASE_URL });
  await sql.connect();
  await sql.query("insert into sites (host) values ($1) on conflict do nothing", [host]);
  // Forms of the tests before would stand in the way of this one.
  await sql.query("update forms set status = 'paused' where kind <> 'embedded'");
  const phone = { viewport: { width: 390, height: 844 } };
  const problems: string[] = [];
  const listen = (p: Page) => {
    p.on("pageerror", (e) => problems.push(e.message));
    p.on("console", (m) => /Content Security Policy/i.test(m.text()) && problems.push(m.text()));
  };
  try {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(OWNER.email);
    await page.getByLabel("Password").fill(OWNER.password);
    await page.locator("form button").last().click();
    await page.waitForURL((u) => u.pathname === "/");

    // A ready design, shown on phones only
    await page.goto("/forms");
    await page.getByRole("button", { name: "New form" }).click();
    const create = page.getByRole("dialog", { name: "New form" });
    await create.getByPlaceholder("Welcome popup").fill("Presents");
    await create.getByText("Gift boxes", { exact: true }).click();
    await expect(create.getByRole("radio", { name: /^Gift boxes/ })).toBeChecked();
    await expect(create.getByText("Kind", { exact: true })).toHaveCount(0);
    if (shots) await page.screenshot({ path: `${shots}/a7-gallery.png` });
    await create.getByRole("button", { name: "Create and edit" }).click();
    await page.waitForURL(/\/forms\/[0-9a-f-]{36}$/);
    await expect(page.getByLabel("Heading", { exact: true })).toHaveValue("Pick a present");
    await page.getByLabel("Seconds", { exact: true }).fill("1");
    await page.getByLabel("Device").selectOption("phone");
    await page.getByLabel("Code of prize 1").fill("GIFT10");
    await page.getByLabel("Weight of prize 2").fill("0");
    await page.getByLabel("Weight of prize 3").fill("0");
    await page.getByLabel(/^Confirm by email/).uncheck();
    await expect(page.frameLocator('iframe[title="Form preview"]').getByRole("heading", { name: "Pick a present" })).toBeVisible();
    if (shots) await page.screenshot({ path: `${shots}/a7-form-editor.png`, fullPage: true });
    await page.getByRole("button", { name: "Go live" }).click();
    await expect(page.getByText("Live", { exact: true })).toBeVisible();

    // On a computer: no popup, but products
    const desk = await browser.newContext();
    const visitor = await desk.newPage();
    listen(visitor);
    await expect(async () => {
      await visitor.goto(`http://${host}/`);
      await expect(visitor.locator("#picks").getByRole("heading", { name: "Picked for you" })).toBeVisible({ timeout: 4000 });
    }).toPass({ timeout: 60_000 });
    await expect(visitor.locator("#picks").getByRole("link").first()).toBeVisible();
    await expect(visitor.locator("#seen > *")).toHaveCount(0);
    await visitor.waitForTimeout(2500);
    await expect(visitor.getByRole("heading", { name: "Pick a present" })).toHaveCount(0);
    if (shots) await visitor.screenshot({ path: `${shots}/a7-picks.png`, fullPage: true });
    await desk.close();

    // On a phone: closed, the tab stays; opened again, a box holds the prize
    const pocket = await browser.newContext(phone);
    const passer = await pocket.newPage();
    listen(passer);
    await passer.goto(`http://${host}/`);
    const present = passer.getByRole("heading", { name: "Pick a present" });
    await expect(present).toBeVisible({ timeout: 15_000 });
    if (shots) await passer.screenshot({ path: `${shots}/a7-gift.png` });
    await passer.getByRole("button", { name: "Close" }).click();
    await expect(present).toHaveCount(0);
    const tab = passer.getByRole("button", { name: "A present for you" });
    await expect(tab).toBeVisible();
    if (shots) await passer.screenshot({ path: `${shots}/a7-tab.png` });
    await tab.click();
    await expect(present).toBeVisible();
    await passer.getByPlaceholder("Email address").fill("boxes@example.com");
    await passer.getByRole("button", { name: "Show me the boxes" }).click();
    await passer.getByRole("button", { name: "Box 2" }).click({ timeout: 15_000 });
    await expect(passer.getByText("You won: 10% off")).toBeVisible();
    await expect(passer.getByText("GIFT10", { exact: true })).toBeVisible();
    if (shots) await passer.screenshot({ path: `${shots}/a7-gift-won.png` });
    await pocket.close();

    // A form for fuller carts: one emptied before it opens keeps it away, one filled again brings it back
    await sql.query(`update forms set trigger = trigger || '{"seconds": 3, "who": {"cartMin": 10}}'::jsonb where name = 'Presents'`);
    const basket = await browser.newContext(phone);
    const buyer = await basket.newPage();
    listen(buyer);
    const worth = (n: number) => buyer.evaluate((x) => (window as unknown as { inboxmill: { push(c: unknown[]): void } }).inboxmill.push(["cart_total", x]), n);
    await buyer.goto(`http://${host}/`);
    await expect(buyer.locator("#picks").getByRole("link").first()).toBeVisible();
    await worth(20);
    await buyer.waitForTimeout(1500);
    await worth(0);
    await buyer.waitForTimeout(4500);
    const offer = buyer.getByRole("heading", { name: "Pick a present" });
    await expect(offer).toHaveCount(0);
    await worth(20);
    await expect(offer).toBeVisible({ timeout: 15_000 });
    await basket.close();

    // A landing page with a form of its own, which asks a question first
    await page.goto("/forms");
    await page.getByRole("button", { name: "New page" }).click();
    const fresh = page.getByRole("dialog", { name: "New landing page" });
    await fresh.getByLabel("Name").fill("Which tea?");
    await fresh.getByRole("button", { name: "Create and edit" }).click();
    await page.waitForURL(/\/forms\/pages\/[0-9a-f-]{36}$/);
    const editorUrl = page.url();
    await page.getByRole("button", { name: "Put live" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Put the form on this page live first." })).toBeVisible();
    await page.getByText("Before the page can go live, put its form live:").getByRole("link", { name: "Which tea?" }).click();
    await page.waitForURL(/\/forms\/[0-9a-f-]{36}$/);
    await page.getByLabel(/^Ask a few questions first/).check();
    await page.getByLabel(/^Confirm by email/).uncheck();
    if (shots) await page.screenshot({ path: `${shots}/a7-quiz-editor.png`, fullPage: true });
    await page.getByRole("button", { name: "Go live" }).click();
    await expect(page.getByText("Live", { exact: true })).toBeVisible();

    await page.goto(editorUrl);
    await page.getByRole("tab", { name: "Page", exact: true }).click();
    await page.getByLabel(/^Title/).fill("Find your tea");
    await page.getByLabel(/^Description/).fill("Two clicks to the tea that suits you.");
    await expect(page.getByText("Not saved yet")).toBeVisible();
    if (shots) await page.screenshot({ path: `${shots}/a7-page-editor.png`, fullPage: true });
    await page.getByRole("button", { name: "Preview", exact: true }).click();
    await expect(page.frameLocator('iframe[title="Page preview"]').getByRole("button", { name: "A present", exact: true })).toBeVisible();
    if (shots) await page.screenshot({ path: `${shots}/a7-page-preview.png`, fullPage: true });
    await page.getByRole("button", { name: "Put live" }).click();
    const link = page.getByRole("link", { name: "Open the page" });
    await expect(link).toBeVisible();
    const address = (await link.getAttribute("href"))!;
    expect(address).toMatch(/\/p\/which-tea$/);

    const walk = await browser.newContext(phone);
    const guest = await walk.newPage();
    listen(guest);
    await guest.goto(address);
    await expect(guest).toHaveTitle("Find your tea");
    await expect(guest.getByText("What are you looking for?")).toBeVisible();
    if (shots) await guest.screenshot({ path: `${shots}/a7-page.png`, fullPage: true });
    await guest.getByRole("button", { name: "A present", exact: true }).click();
    await guest.getByPlaceholder("Email address").fill("quiz@example.com");
    await guest.getByRole("button", { name: "Subscribe" }).click();
    await expect(guest.getByRole("link", { name: /Sencha|Teapot/ }).first()).toBeVisible({ timeout: 15_000 });
    if (shots) await guest.screenshot({ path: `${shots}/a7-quiz-result.png`, fullPage: true });
    expect((await walk.cookies()).filter((c) => c.name === "im_v")).toEqual([]);
    expect((await sql.query("select fields ->> 'quiz_taste' as taste from contacts where email = 'quiz@example.com'")).rows).toEqual([{ taste: "A present" }]);
    await page.goto("/forms");
    const row = page.getByRole("row").filter({ hasText: "/p/which-tea" });
    await expect(row).toContainText("100");
    await expect(page.getByRole("row").filter({ hasText: "Presents" })).toContainText("Popup");
    if (shots) await page.screenshot({ path: `${shots}/a7-forms.png`, fullPage: true });

    // A question in an email that went out: one click answers it
    const question = { id: "ask1", type: "survey", kind: "nps" as const, question: "Would you recommend us?", options: [] };
    const [sent] = (await sql.query("select s.id, s.campaign_id from sends s join contacts c on c.id = s.contact_id join campaigns k on k.id = s.campaign_id where k.flow_id is null and k.ab_test is null and s.variant is null limit 1")).rows as { id: string; campaign_id: string }[];
    await sql.query("update campaigns set blocks = blocks || $2::jsonb where id = $1", [sent.campaign_id, JSON.stringify([question])]);
    const answer = await walk.newPage();
    listen(answer);
    const asked = (n: number) => `/q/${signToken({ k: "q", s: sent.id, l: replyOf(question, n)! })}`;
    // A mail scanner that only opens the address has answered nothing
    expect((await page.request.get(asked(3))).ok()).toBe(true);
    expect((await sql.query("select 1 from survey_answers")).rows).toEqual([]);
    await answer.goto(asked(9));
    await expect(answer.getByText("Thank you, we have your answer.")).toBeVisible();
    await answer.getByLabel("Would you like to add something?").fill("Fast and friendly.");
    if (shots) await answer.screenshot({ path: `${shots}/a7-answer.png`, fullPage: true });
    await answer.getByRole("button", { name: "Send" }).click();
    await expect(answer.getByText("Thank you. We read every word.")).toBeVisible();
    await page.goto(`/campaigns/${sent.campaign_id}`);
    await expect(page.getByText("Would you recommend us?")).toBeVisible();
    await expect(page.getByText("Fast and friendly.")).toBeVisible();
    if (shots) await page.screenshot({ path: `${shots}/a7-report.png`, fullPage: true });

    // The same question in the editor of a new email
    await page.goto("/campaigns");
    await page.getByRole("button", { name: "New campaign" }).first().click();
    await page.getByRole("dialog", { name: "New campaign" }).getByPlaceholder("Winter tea letter").fill("One question");
    await page.getByRole("button", { name: "Create and edit" }).click();
    await page.waitForURL(/\/campaigns\/[^/]+\/edit$/);
    await page.getByRole("button", { name: "Next: design" }).click();
    await expect(page.getByRole("region", { name: "Add a block" }).getByRole("button", { name: "Signup form", exact: true })).toHaveCount(0);
    await addBlock(page, "Question");
    await expect(page.getByLabel("The question")).toBeVisible();
    if (shots) await page.screenshot({ path: `${shots}/a7-survey-editor.png`, fullPage: true });
    await walk.close();
    expect(problems).toEqual([]);
  } finally {
    await sql.end();
    shop.close();
  }
});

test("the owner arranges the reports, sees what sells and what a customer is worth, downloads a table and gets the week by email", async ({ page }) => {
  const shots = process.env.E2E_SHOTS;
  const sql = new Db({ connectionString: E2E.env.DATABASE_URL });
  await sql.connect();
  try {
    // A year of a small tea shop
    await sql.query("insert into shops (url, consumer_key, secret, currency) select 'http://127.0.0.1:9', 'ck', 'x', 'EUR' where not exists (select 1 from shops)");
    const currency = (await sql.query("select currency from shops limit 1")).rows[0].currency;
    const names = ["Sencha Yabukita", "Clay teapot", "Genmaicha", "Travel mug"];
    const cents = [1800, 6400, 1500, 2900];
    for (const [i, name] of names.entries()) await sql.query("insert into products (external_id, name) values ($1, $2) on conflict do nothing", [`rep-${i}`, name]);
    await sql.query("insert into product_pairs (product, other, people) values ('rep-0', 'rep-1', 14), ('rep-0', 'rep-2', 9), ('rep-1', 'rep-3', 4) on conflict do nothing");
    let n = 0;
    for (let who = 0; who < 60; who++) {
      const first = who % 4;
      for (let k = 0; k <= who % 3; k++) {
        const what = k ? (first + k) % 4 : first;
        const items = [{ productId: `rep-${what}`, name: names[what], quantity: 1, totalCents: cents[what] }];
        n++;
        await sql.query("insert into orders (external_id, number, email, status, total_cents, currency, placed_at, items) values ($1, $1, $2, 'completed', $3, $4, now() - make_interval(days => $5), $6)", [`rep-${n}`, `buyer${who}@tea.example`, cents[what], currency, Math.max(0, 350 - who * 6 - k * 25), JSON.stringify(items)]);
      }
    }

    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(OWNER.email);
    await page.getByLabel("Password").fill(OWNER.password);
    await page.locator("form button").last().click();
    await page.waitForURL((u) => u.pathname === "/");
    await page.goto("/reports");
    const card = (name: string) => page.getByRole("region", { name, exact: true }).first();
    await expect(card("Where sales come from").getByText("Not from an email", { exact: true })).toBeVisible();
    await expect(card("What sells").getByRole("row", { name: /Sencha Yabukita/ })).toBeVisible();
    await expect(card("What a customer is worth").getByRole("row", { name: /^Q\d 20\d\d/ }).first()).toBeVisible();
    await expect(page.getByRole("heading", { name: "Bought by the same people" })).toHaveCount(0);
    if (shots) await page.screenshot({ path: `${shots}/a10-reports.png`, fullPage: true });

    // Two cards more, one fewer, and the pairs on top
    await page.getByRole("button", { name: "Arrange" }).click();
    const arrange = page.getByRole("dialog", { name: "Arrange your reports" });
    await arrange.getByRole("checkbox", { name: /^Bought by the same people/ }).check();
    await arrange.getByRole("checkbox", { name: /^What a first purchase leads to/ }).check();
    await arrange.getByRole("checkbox", { name: /^Other channels/ }).uncheck();
    const up = arrange.getByRole("button", { name: "Move up: Bought by the same people" });
    while (await up.isEnabled()) await up.click();
    if (shots) await page.screenshot({ path: `${shots}/a10-arrange.png` });
    await arrange.getByRole("button", { name: "Save" }).click();
    await expect(arrange).toHaveCount(0);
    await expect(card("Bought by the same people").getByText("Sencha Yabukita and Clay teapot")).toBeVisible();
    await page.reload();
    await expect(card("What a first purchase leads to").getByRole("row", { name: /Clay teapot/ })).toBeVisible();
    await expect(page.locator("main h2").first()).toHaveText("Bought by the same people");
    await expect(page.getByRole("heading", { name: "Other channels" })).toHaveCount(0);
    if (shots) await page.screenshot({ path: `${shots}/a10-arranged.png`, fullPage: true });
    if (shots) for (const [file, name] of [["products", "What sells"], ["value", "What a customer is worth"], ["first", "What a first purchase leads to"], ["flows", "Sales by flow"]]) await card(name).screenshot({ path: `${shots}/a10-${file}.png` });
    await page.setViewportSize({ width: 390, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    if (shots) await page.screenshot({ path: `${shots}/a10-phone.png`, fullPage: true });
    await page.setViewportSize({ width: 1280, height: 900 });

    // A table as a file
    const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download “What sells” as CSV" }).click()]);
    expect(file.suggestedFilename()).toMatch(/^products-\d{4}-\d\d-\d\d\.csv$/);
    const text = readFileSync((await file.path())!, "utf8");
    expect(text).toMatch(/^product_id,product,pieces,/);
    expect(text).not.toContain("@tea.example");

    // The week by email: now to the one who asks, and every Monday to whoever is chosen
    await page.getByRole("button", { name: "Weekly email" }).click();
    const weekly = page.getByRole("dialog", { name: "Weekly email" });
    const before = smtp.messages.length;
    await weekly.getByRole("button", { name: "Send me last week’s now" }).click();
    await expect(weekly.getByText(`Sent to ${OWNER.email}.`)).toBeVisible({ timeout: 20_000 });
    const mail = smtp.messages.slice(before).find((x) => x.to === OWNER.email && x.subject.startsWith("Last week: "))!;
    expect(mail.html).toContain("The week before");
    await weekly.getByRole("checkbox", { name: new RegExp(OWNER.email) }).check();
    if (shots) await page.screenshot({ path: `${shots}/a10-weekly.png` });
    await weekly.getByRole("button", { name: "Save" }).click();
    await expect(weekly).toHaveCount(0);
    await page.getByRole("button", { name: "Weekly email" }).click();
    await expect(weekly.getByRole("checkbox", { name: new RegExp(OWNER.email) })).toBeChecked();
    if (shots) {
      await page.setContent(mail.html);
      await page.screenshot({ path: `${shots}/a10-weekly-mail.png`, fullPage: true });
    }
  } finally {
    await sql.end();
  }
});
