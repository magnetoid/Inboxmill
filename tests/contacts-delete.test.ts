import { eq } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeEach, describe, expect, test } from "vitest";
import UnsubscribePage from "@/app/u/[token]/page";
import { db } from "@/db";
import { campaigns, contacts, customEvents, events, imports, messages, orders, sends, suppressions } from "@/db/schema";
import { deliveryByProvider } from "@/lib/campaigns/delivery";
import { recordBounce, recordUnsubscribe } from "@/lib/campaigns/events";
import { runCampaign, startCampaign } from "@/lib/campaigns/send";
import { createCampaign, getCampaign, updateCampaign } from "@/lib/campaigns/service";
import { createImport, runImport } from "@/lib/contacts/import";
import { deleteContact, listContacts, setStatus, upsertContact } from "@/lib/contacts/service";
import { signToken } from "@/lib/crypto";
import { createKey } from "@/lib/mcp/keys";
import { saveProvider } from "@/lib/providers";
import { stopBoss } from "@/lib/queue";
import { cohorts, report } from "@/lib/reports";
import { sales } from "@/lib/reports/sales";
import { confirmSignup, deliverConfirms, subscribe } from "@/lib/site/subscribe";
import { createForm, setFormStatus, updateForm } from "@/lib/site/forms";
import { resetDb } from "./helpers/db";
import { call, connect } from "./helpers/mcp";
import { startFakeSmtp } from "./helpers/smtp";

beforeEach(resetDb);
afterAll(stopBoss);

const order = (n: number, over: Partial<typeof orders.$inferInsert>) => ({ externalId: `o${n}`, number: `${n}`, status: "completed", totalCents: 1000, currency: "EUR", placedAt: new Date(Date.now() - (10 - n) * 3_600_000), ...over });

test("deleting a contact takes their address, number and messages out of what is kept, and the reports stay the same", async () => {
  const { contact: ana } = await upsertContact({ email: "ana@gmail.com", firstName: "Ana" });
  const { contact: ben } = await upsertContact({ email: "ben@example.com" });
  await db.update(contacts).set({ phone: "+381601234567" }).where(eq(contacts.id, ana.id));
  const [mail] = await db.insert(campaigns).values({ name: "News" }).returning();
  const [sms] = await db.insert(campaigns).values({ name: "Text", channel: "sms" }).returning();
  const now = new Date();
  const [sent, again, texted, bounced, failed, older, leaving, skipped] = await db
    .insert(sends)
    .values([
      { campaignId: mail.id, contactId: ana.id, email: "ana@gmail.com", status: "sent", sentAt: now, firstOpenedAt: now },
      { campaignId: mail.id, contactId: ana.id, email: "ana@gmail.com", entryKey: "cart", status: "sent", sentAt: now },
      { campaignId: sms.id, contactId: ana.id, email: "ana@gmail.com", status: "sent", sentAt: now, phone: "+381601234567" },
      // What the mail server and Twilio answered names them too.
      { campaignId: mail.id, contactId: ana.id, email: "ana@gmail.com", entryKey: "a", status: "bounced", sentAt: now, error: "550 5.1.1 <Ana@gmail.com>: no such user" },
      { campaignId: sms.id, contactId: ana.id, email: "ana@gmail.com", entryKey: "b", status: "failed", phone: "+381601234567", error: "The number +381601234567 is not reachable." },
      // From before an earlier deletion, when the address was left behind.
      { campaignId: mail.id, contactId: null, email: "ana@gmail.com", entryKey: "c", status: "sent", sentAt: now },
      // On its way when they are deleted.
      { campaignId: mail.id, contactId: ana.id, email: "ana@gmail.com", entryKey: "d", status: "sending" },
      { campaignId: mail.id, contactId: ana.id, email: "ana@gmail.com", entryKey: "e", status: "skipped", error: "Opened the earlier email before this one went out." },
    ])
    .returning();
  await db.insert(sends).values({ campaignId: sms.id, contactId: ben.id, email: "ben@example.com", status: "sent", sentAt: now, phone: "+381609999999" });
  await db.insert(events).values({ sendId: bounced.id, campaignId: mail.id, kind: "bounce", meta: { permanent: true, detail: "550 5.1.1 <ana@gmail.com>: no such user" } });
  await db.insert(orders).values([order(1, { email: "ana@gmail.com", contactId: ana.id }), order(2, { email: "ana@gmail.com", contactId: ana.id }), order(3, { email: "ben@example.com", contactId: ben.id }), order(4, { email: null, contactId: ana.id }), order(5, { email: "ana@gmail.com", contactId: null })]);
  await db.insert(messages).values([
    { contactId: ana.id, channel: "sms", to: "+381601234567", body: "Hi Ana", status: "failed", error: "Could not reach +381601234567." },
    { contactId: ben.id, channel: "sms", to: "+381609999999", body: "Hi Ben", status: "sent" },
  ]);
  await db.insert(customEvents).values([
    { contactId: ana.id, email: "ana@gmail.com", name: "Started trial" },
    { contactId: null, email: "ana@gmail.com", name: "Viewed pricing" },
    { contactId: ben.id, email: "ben@example.com", name: "Started trial" },
  ]);
  await setStatus(ana.id, "unsubscribed");
  const numbers = async () => ({ report: await report(30), sales: await sales(30), cohorts: await cohorts(), services: await deliveryByProvider(30) });
  const before = await numbers();
  expect(before.report).toMatchObject({ sent: 4, opened: 1, texts: { sms: 3 } });
  expect(before.sales).toMatchObject({ fresh: { orders: 2 }, returning: { orders: 2 } });
  expect(before.services).toMatchObject([{ provider: "gmail", sent: 4, bounced: 1 }]);

  await deleteContact(ana.id);

  const all = await db.select().from(sends);
  expect(all).toHaveLength(9);
  const row = (id: string) => all.find((s) => s.id === id)!;
  for (const s of [sent, again, texted, older]) expect(row(s.id)).toMatchObject({ status: "sent", contactId: null });
  // Large mail services only: a domain of their own could say who it was.
  for (const s of [sent, again, texted, bounced, failed, older, leaving]) expect(row(s.id).email).toMatch(new RegExp(`^deleted-[0-9a-f]{64}-${s.id}@gmail\\.com$`));
  expect(row(leaving.id).status).toBe("skipped"); // the worker takes it from here only while it says "sending"
  expect(row(skipped.id).error).toBe("Opened the earlier email before this one went out.");
  expect(row(sent.id)).toMatchObject({ phone: null, firstOpenedAt: now });
  expect(row(texted.id).phone).toBe(""); // null would make it an email in the reports
  expect(all.find((s) => s.email === "ben@example.com")).toMatchObject({ contactId: ben.id, phone: "+381609999999" });

  // Still one buyer who came back, without saying who.
  const kept = await db.select().from(orders).orderBy(orders.externalId);
  expect(kept.map((o) => o.email)).toEqual([`deleted-${ana.id}`, `deleted-${ana.id}`, "ben@example.com", null, `deleted-${ana.id}`]);
  expect((await db.select().from(messages).orderBy(messages.body)).map((x) => [x.to, x.body])).toEqual([["", ""], ["+381609999999", "Hi Ben"]]);
  expect((await db.select().from(customEvents)).map((e) => e.email)).toEqual(["ben@example.com"]);
  // So the person is never mailed again.
  expect((await db.select().from(suppressions)).map((s) => s.email)).toEqual(["ana@gmail.com"]);
  expect(await numbers()).toEqual(before);
  const rest = JSON.stringify([all, kept, await db.select().from(messages), await db.select().from(events), await db.select().from(customEvents)]);
  expect(rest).not.toMatch(/ana@gmail\.com|381601234567/i);
});

test("someone deleted while a campaign waits is left out, and the rest get it", async () => {
  const smtp = await startFakeSmtp();
  try {
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
    const { contact: ana } = await upsertContact({ email: "ana@example.com" });
    await upsertContact({ email: "ben@example.com" });
    const c = await updateCampaign((await createCampaign("News")).id, { subject: "Hello", blocks: [{ id: "t", type: "text", text: "Hi." }] });
    expect(await startCampaign(c.id)).toEqual({ ok: true, recipients: 2 });

    await deleteContact(ana.id);
    await runCampaign(c.id, { sleep: async () => {} });

    expect(smtp.messages.map((x) => x.to)).toEqual(["ben@example.com"]);
    expect((await getCampaign(c.id))?.status).toBe("sent");
    const rows = await db.select().from(sends).orderBy(sends.status);
    expect(rows.map((s) => s.status).sort()).toEqual(["sent", "skipped"]);
    expect(rows.find((s) => s.status === "skipped")!.email).toMatch(/^deleted-[0-9a-f]{64}-[0-9a-f-]{36}$/);
  } finally {
    await smtp.stop();
  }
});

test("search finds a full name as the list shows it", async () => {
  await upsertContact({ email: "ap@example.com", firstName: "Ana", lastName: "Petrovic" });
  await upsertContact({ email: "aj@example.com", firstName: "Ana", lastName: "Jovic" });
  await upsertContact({ email: "nobody@example.com" });
  const find = async (search: string) => (await listContacts({ search, page: 1, pageSize: 50 })).rows.map((r) => r.email);
  expect(await find("Ana Petrovic")).toEqual(["ap@example.com"]);
  expect(await find("ana pet")).toEqual(["ap@example.com"]);
  expect((await find("ana")).sort()).toEqual(["aj@example.com", "ap@example.com"]);
  expect(await find("Petrovic Ana")).toEqual([]);
});

// Emails they got before are still in their inbox, and can be answered long after the contact is gone.
describe("an email from before the deletion", () => {
  const ANA = "ana@example.com";
  const list = async () => (await db.select().from(suppressions)).map((s) => [s.email, s.reason]);
  const status = async () => (await db.select({ status: contacts.status }).from(contacts).where(eq(contacts.email, ANA)))[0]?.status;
  const importAna = async () => {
    const id = await createImport({ fileName: "a.csv", csv: `email,status\n${ANA},subscribed`, mapping: { email: "email", status: "status" } });
    await runImport(id);
    expect((await db.select().from(imports).where(eq(imports.id, id)))[0]).toMatchObject({ status: "done", added: 1 });
  };

  async function gotAndDeleted() {
    const { contact } = await upsertContact({ email: ANA });
    const [c] = await db.insert(campaigns).values({ name: "News" }).returning();
    const [send] = await db.insert(sends).values({ campaignId: c.id, contactId: contact.id, email: ANA, status: "sent", sentAt: new Date(), providerMessageId: "m-1" }).returning();
    await deleteContact(contact.id);
    return send;
  }

  test("unsubscribing blocks them, without their address, until they are added again", async () => {
    const send = await gotAndDeleted();
    expect(await recordUnsubscribe(send.id)).toBe(true);
    expect(await recordUnsubscribe(send.id)).toBe(true);
    const kept = await list();
    expect(kept).toEqual([[expect.stringMatching(/^deleted-[0-9a-f]{64}$/), "unsubscribed"]]);

    // Someone else is not affected.
    expect((await upsertContact({ email: "ben@example.com" })).contact.status).toBe("subscribed");
    expect((await upsertContact({ email: ANA })).contact.status).toBe("unsubscribed");
    expect(await list()).toEqual([[ANA, "unsubscribed"]]);
    // Nothing is left behind that would block them after the owner brings them back.
    const id = (await db.select().from(contacts).where(eq(contacts.email, ANA)))[0].id;
    await setStatus(id, "subscribed", { byOwner: true });
    expect(await list()).toEqual([]);
    await deleteContact(id);
    expect((await upsertContact({ email: ANA })).contact.status).toBe("subscribed");
  });

  test("a file that says they are subscribed does not bring them back", async () => {
    const send = await gotAndDeleted();
    await recordUnsubscribe(send.id);
    await importAna();
    expect(await status()).toBe("unsubscribed");
  });

  test("only they can bring themselves back, by confirming a new signup", async () => {
    const smtp = await startFakeSmtp();
    try {
      await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
      const send = await gotAndDeleted();
      await recordUnsubscribe(send.id);
      const f = await createForm({ name: "F", kind: "popup" });
      await updateForm(f.id, { confirm: true });
      await setFormStatus(f.id, "live");
      expect(await subscribe({ formId: f.id, email: ANA })).toMatchObject({ ok: true });
      expect(await status()).toBe("unsubscribed");
      expect(await deliverConfirms()).toBe(1);
      const [c] = await db.select().from(contacts).where(eq(contacts.email, ANA));
      expect(await confirmSignup(signToken({ k: "s", s: c.id, l: c.confirmNonce! }))).toEqual({ ok: true });
      expect(await status()).toBe("subscribed");
      expect(await list()).toEqual([]);
    } finally {
      await smtp.stop();
    }
  });

  test("a spam report outweighs what is known when they come back", async () => {
    const send = await gotAndDeleted();
    await recordUnsubscribe(send.id);
    expect(await recordBounce(ANA, "m-1", "complaint")).toBe(true);
    expect(await list()).toEqual([[ANA, "complained"]]);
    expect((await upsertContact({ email: ANA })).contact.status).toBe("complained");
  });

  test("unsubscribing after they were added again stops the new contact", async () => {
    const send = await gotAndDeleted();
    await upsertContact({ email: "ben@example.com" });
    await upsertContact({ email: ANA });
    expect(await status()).toBe("subscribed");
    await recordUnsubscribe(send.id);
    expect(await status()).toBe("unsubscribed");
    expect(await list()).toEqual([[ANA, "unsubscribed"]]);
  });

  test("a spam report or bounce that comes late blocks the address it names, and no other", async () => {
    const send = await gotAndDeleted();
    expect(await recordBounce("someone-else@example.com", "m-1", "complaint")).toBe(false);
    expect(await recordBounce(ANA, "not-ours", "complaint")).toBe(false);
    expect(await list()).toEqual([]);

    expect(await recordBounce("Ana@example.com", "m-1", "bounce", { permanent: false, detail: `450 <${ANA}> is full` })).toBe(true);
    expect(await list()).toEqual([]);
    expect(await recordBounce("Ana@example.com", "m-1", "complaint")).toBe(true);
    expect(await list()).toEqual([[ANA, "complained"]]);
    expect((await db.select().from(sends).where(eq(sends.id, send.id)))[0].status).toBe("complained");
    expect(JSON.stringify(await db.select().from(events))).not.toContain(ANA);
    await importAna();
    expect(await status()).toBe("complained");
  });

  test("a spam report after they were added again marks the new contact", async () => {
    await gotAndDeleted();
    await upsertContact({ email: ANA });
    expect(await recordBounce(ANA, "m-1", "complaint")).toBe(true);
    expect(await status()).toBe("complained");
  });

  test("no page or report shows what is kept instead of the address", async () => {
    const send = await gotAndDeleted();
    const token = signToken({ k: "u", s: send.id });
    const page = async (q: { done?: string }) => renderToStaticMarkup(await UnsubscribePage({ params: Promise.resolve({ token }), searchParams: Promise.resolve(q) }));
    expect(await page({})).toContain("Unsubscribe from this sender?");
    expect(await page({ done: "1" })).toContain("You will get no more emails from this sender.");
    expect((await page({})) + (await page({ done: "1" }))).not.toContain("deleted-");

    const client = await connect((await createKey({ name: "Reader", access: "read" })).secret);
    const report = await call(client, "get_campaign_report", { id: send.campaignId });
    expect(report.data.recipients.rows).toMatchObject([{ email: null, contact_id: null, status: "sent" }]);
  });
});
