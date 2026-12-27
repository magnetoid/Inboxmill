import { createServer, type AddressInfo, type Socket } from "node:net";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, test, vi } from "vitest";

vi.mock("@/lib/session", () => ({ requireUser: async () => ({ id: "u1", email: "owner@example.com", name: "Owner", role: "owner" }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", async (original) => ({ ...(await original<object>()), usePathname: () => "/", useRouter: () => ({}) }));

import { db } from "@/db";
import { eq } from "drizzle-orm";
import { campaigns, contacts, flows } from "@/db/schema";
import { createCampaign, sendTest, updateCampaign } from "@/lib/campaigns/service";
import { noteError } from "@/lib/connectors/store";
import { saveBrand } from "@/lib/email/brand";
import { NO_BRAND } from "@/lib/email/theme";
import { firstSteps, stoppedFlows } from "@/lib/home";
import { createRequest, listRequests } from "@/lib/mcp/connection-requests";
import { createKey } from "@/lib/mcp/keys";
import { checkActiveProvider, getActiveProvider, getActiveProviderRow, saveProvider } from "@/lib/providers";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { startFakeSmtp } from "./helpers/smtp";

// Other test files share this module cache (isolate: false) and may have loaded these with the real
// session. Load them again, after the mocks above.
vi.resetModules();
const { sendInfoAction } = await import("@/app/(app)/campaigns/actions");
const { saveProviderAction, sendTestEmailAction } = await import("@/app/(app)/settings/actions");
const { approveRequestAction } = await import("@/app/(app)/settings/request-actions");
const { Shell } = await import("@/components/shell");

// The tests' database starts with a business address; a new install has none.
beforeEach(async () => {
  await resetDb();
  await saveBrand(NO_BRAND);
});

const form = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};
const smtpForm = (port: number, extra: Record<string, string> = {}) =>
  form({ kind: "smtp", host: "127.0.0.1", port: String(port), user: "shop", password: "secret", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: "10", ...extra });
const plainSmtp = (port: number) => ({ kind: "smtp" as const, host: "127.0.0.1", port, secure: false, user: "", password: "", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 10 });
const address = () => saveBrand({ ...NO_BRAND, footer: "Shop Ltd, 1 Main Street, Dublin" });

test("the first steps on Home include the business name and postal address", async () => {
  expect(await firstSteps()).toEqual({ provider: false, address: false, contacts: false });
  await address();
  expect(await firstSteps()).toEqual({ provider: false, address: true, contacts: false });
  await saveProvider(plainSmtp(25));
  await makeContact();
  expect(await firstSteps()).toEqual({ provider: true, address: true, contacts: true });
});

test("the send panel learns whether the address is there", async () => {
  const c = await createCampaign("News");
  expect((await sendInfoAction(c.id)).address).toBe(false);
  await address();
  expect((await sendInfoAction(c.id)).address).toBe(true);
});

test("the send panel learns whether there is anyone to send to at all", async () => {
  const c = await createCampaign("News");
  const waiting = await makeContact({ email: "waiting@example.com" });
  await db.update(contacts).set({ status: "pending" }).where(eq(contacts.id, waiting.id));
  expect(await sendInfoAction(c.id)).toMatchObject({ recipients: 0, subscribed: 0 });
  await makeContact({ email: "reader@example.com" });
  await updateCampaign(c.id, { filter: { version: 1, match: "all", conditions: [{ type: "tag", op: "has", tag: "nobody-has-this" }] } });
  expect(await sendInfoAction(c.id)).toMatchObject({ recipients: 0, subscribed: 1 });
  // A text goes to people who agreed to texts: the count of subscribers says nothing there.
  expect((await sendInfoAction((await createCampaign("Sale", "sms")).id)).subscribed).toBeUndefined();
});

test("a text campaign is not held back by the address", async () => {
  const c = await createCampaign("Sale", "sms");
  expect((await sendInfoAction(c.id)).address).toBe(true);
});

test("a provider that refuses the login is saved with a warning", async () => {
  const smtp = await startFakeSmtp({ rejectLogin: true });
  try {
    const r = await saveProviderAction(null, smtpForm(smtp.port));
    expect(r?.ok).toBe("Saved.");
    expect(r?.warning).toMatch(/Invalid login/);
    expect(await getActiveProviderRow()).toMatchObject({ kind: "smtp", fromEmail: "shop@example.com" });
  } finally {
    await smtp.stop();
  }
});

test("a provider that cannot be reached is saved with a warning", async () => {
  const r = await saveProviderAction(null, smtpForm(1));
  expect(r?.ok).toBe("Saved.");
  expect(r?.warning).toBeTruthy();
  expect(await getActiveProviderRow()).not.toBeNull();
});

test("a provider that accepts the details is saved without a warning, also when the password is kept", async () => {
  const smtp = await startFakeSmtp();
  try {
    expect(await saveProviderAction(null, smtpForm(smtp.port))).toEqual({ ok: "Saved." });
    expect(smtp.counts.connections).toBe(1);
    expect(await saveProviderAction(null, smtpForm(smtp.port, { password: "", fromName: "Shop two" }))).toEqual({ ok: "Saved." });
    expect(smtp.counts.connections).toBe(2);
    expect((await getActiveProviderRow())?.fromName).toBe("Shop two");
  } finally {
    await smtp.stop();
  }
});

test("fields that are wrong are still refused before anything is saved or asked", async () => {
  const smtp = await startFakeSmtp();
  try {
    expect(await saveProviderAction(null, smtpForm(smtp.port, { fromEmail: "nope" }))).toEqual({ error: "Enter a valid from address." });
    expect(await getActiveProviderRow()).toBeNull();
    expect(smtp.counts.connections).toBe(0);
  } finally {
    await smtp.stop();
  }
});

test("a server that never answers does not hold the save up for longer than the limit", async () => {
  const open: Socket[] = [];
  const silent = createServer((s) => void open.push(s));
  await new Promise<void>((r) => silent.listen(0, "127.0.0.1", r));
  try {
    await saveProvider(plainSmtp((silent.address() as AddressInfo).port));
    const before = Date.now();
    expect(await checkActiveProvider(300)).toMatch(/did not answer/);
    expect(Date.now() - before).toBeLessThan(5000);
  } finally {
    open.forEach((s) => s.destroy());
    await new Promise((r) => silent.close(r));
  }
});

test("a failed check is remembered until the details work: by a new save or by a test email", async () => {
  const smtp = await startFakeSmtp();
  try {
    await saveProviderAction(null, smtpForm(1));
    expect((await getActiveProviderRow())?.lastError).toBeTruthy();
    expect((await firstSteps()).provider).toBe(false);
    await saveProviderAction(null, smtpForm(smtp.port));
    expect((await getActiveProviderRow())?.lastError).toBeNull();
    expect((await firstSteps()).provider).toBe(true);

    // The check may fail where sending works. The test email proves it.
    await saveProvider(plainSmtp(smtp.port));
    await noteError((await getActiveProviderRow())!.id, "Not allowed to look");
    expect(await sendTestEmailAction()).toMatchObject({ ok: expect.stringContaining("owner@example.com") });
    expect(smtp.messages).toHaveLength(1);
    expect((await getActiveProviderRow())?.lastError).toBeNull();
  } finally {
    await smtp.stop();
  }
});

test("any email that goes out clears a failed check, and one that fails does not", async () => {
  const smtp = await startFakeSmtp();
  try {
    await saveProvider(plainSmtp(smtp.port));
    const id = (await getActiveProviderRow())!.id;
    const error = async () => (await getActiveProviderRow())?.lastError;
    const c = await createCampaign("News");

    await noteError(id, "Not allowed to look");
    expect(await sendTest(c.id, "owner@example.com")).toMatchObject({ ok: true });
    expect(await error()).toBeNull();

    // Details saved while an older run is still sending: what that run sends says nothing about them.
    await noteError(id, "Not allowed to look");
    const older = (await getActiveProvider())!;
    await noteError(id, "Invalid login");
    expect(await older.provider.send({ to: "ana@example.com", subject: "Hi", html: "<p>Hi</p>", text: "Hi", headers: {} })).toMatchObject({ ok: true });
    expect(await error()).toBe("Invalid login");

    await saveProvider(plainSmtp(1));
    await noteError(id, "Not reachable");
    expect(await sendTest(c.id, "owner@example.com")).toMatchObject({ ok: false });
    expect(await error()).toBe("Not reachable");
  } finally {
    await smtp.stop();
  }
});

test("the header says when the mail provider needs a look", () => {
  const header = (sending: "yes" | "check" | "no") => renderToStaticMarkup(createElement(Shell, { owner: { name: "Owner", email: "owner@example.com", role: "owner" }, sending, children: null }));
  expect(header("yes")).toContain("Mail provider connected");
  expect(header("no")).toContain("Connect a mail provider");
  const check = header("check");
  expect(check).toMatch(/href="\/settings#mail"[^]*Check your mail provider/);
  expect(check).not.toContain("Mail provider connected");
});

test("approving an agent's mail provider says when its details do not work, and keeps the approval", async () => {
  const smtp = await startFakeSmtp();
  try {
    const { key } = await createKey({ name: "Janus", access: "prepare" });
    const ask = (port: number) => createRequest(key.id, "mail_provider", { type: "smtp", host: "127.0.0.1", port, from_name: "Shop", from_email: "shop@example.com" });
    const bad = await approveRequestAction((await ask(1)).id);
    expect(bad).toMatchObject({ ok: true, warning: expect.stringMatching(/./) });
    expect((await listRequests())[0].status).toBe("approved");
    expect(await approveRequestAction((await ask(smtp.port)).id)).toEqual({ ok: true });
    expect(smtp.counts.connections).toBe(1);
  } finally {
    await smtp.stop();
  }
});

test("Home hears of a live flow whose email is paused, and of no other", async () => {
  const flow = async (name: string, status: "live" | "paused", mails: ("sending" | "paused")[]) => {
    const [f] = await db.insert(flows).values({ name, status, trigger: { type: "subscribed" }, steps: [] } as never).returning();
    for (const s of mails) await db.insert(campaigns).values({ name, flowId: f.id, status: s });
    return f.id;
  };
  const id = await flow("Welcome", "live", ["paused", "paused", "sending"]);
  await flow("Running", "live", ["sending"]);
  await flow("Off", "paused", ["paused"]);
  expect(await stoppedFlows()).toEqual([{ id, name: "Welcome", emails: 2 }]);
});
