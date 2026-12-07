import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startFakeSmtp } from "../tests/helpers/smtp";
import { startFakeWoo, wooOrder, wooProduct, WOO_KEY, WOO_SECRET } from "../tests/helpers/woo";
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
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/settings-request-review.png` });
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

  // The owner makes a popup and puts it live
  await page.goto("/forms");
  await page.getByRole("button", { name: "New form" }).click();
  const create = page.getByRole("dialog", { name: "New form" });
  await create.getByPlaceholder("Welcome popup").fill("Welcome popup");
  await create.getByRole("button", { name: "Create and edit" }).click();
  await page.waitForURL(/\/forms\/[0-9a-f-]{36}$/);
  await page.getByLabel("Heading", { exact: true }).fill("Tea news, twice a month");
  await page.getByLabel("Seconds", { exact: true }).fill("1");
  await page.getByLabel("Tags to add").fill("popup");
  await expect(page.frameLocator('iframe[title="Form preview"]').getByRole("heading", { name: "Tea news, twice a month" })).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/form-editor.png`, fullPage: true });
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
    if (shots) await visitor.screenshot({ path: `${shots}/shop-popup.png` });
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
    if (shots) await page.screenshot({ path: `${shots}/settings-shop.png`, fullPage: true });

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
    await expect(page.getByRole("heading", { name: "Your shop" })).toBeVisible();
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
  await expect(page.getByRole("button", { name: "Continue to send" })).toHaveCount(0);
  await page.getByRole("textbox", { name: "Subject", exact: true }).fill("Welcome aboard");
  const add = page.getByText("Add a block").locator("..");
  await add.getByRole("button", { name: "Text", exact: true }).click();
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
  if (shots) await page.screenshot({ path: `${shots}/flow-editor.png`, fullPage: true });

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
  await tw.getByLabel("Account SID").fill("nope");
  await tw.getByLabel("Auth token").fill("x");
  await tw.getByRole("button", { name: "Save" }).click();
  await expect(tw.getByRole("alert")).toContainText("starts with AC");
  if (shots) await page.screenshot({ path: `${shots}/settings-twilio.png` });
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
    await expect(page.getByText("What worked best")).toBeVisible();
    await expect(page.getByRole("table").getByRole("link").first()).toBeVisible();
    await page.getByRole("link", { name: "90 days" }).click();
    await expect(page.getByText(/last 90 days/)).toBeVisible();
    if (shots) await page.screenshot({ path: `${shots}/reports.png`, fullPage: true });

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
    if (shots) await page.screenshot({ path: `${shots}/janus-chat.png`, fullPage: true });

    // The conversation is still there after a reload, and a refusal reads as a plain sentence
    await page.reload();
    await expect(page.getByRole("log")).toContainText("How did my last campaign do?");
    janus.script.push({ status: 401 });
    await page.getByLabel("Message to Janus").fill("And the one before?");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("log").getByRole("alert")).toContainText("did not accept the key");

    await page.getByRole("button", { name: "New chat" }).click();
    await expect(page.getByRole("log")).not.toContainText("reached 3 people");
  } finally {
    await janus.close();
  }
});
