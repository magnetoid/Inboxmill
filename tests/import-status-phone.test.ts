import { afterAll, beforeEach, expect, test, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { contacts, imports, messages, sends, webhookDeliveries, webhookEndpoints } from "@/db/schema";
import { createImport, guessMapping, parseCsvHeader, runImport } from "@/lib/contacts/import";
import { exportContacts } from "@/lib/contacts/export";
import * as service from "@/lib/contacts/service";
import { createCampaign } from "@/lib/campaigns/service";
import { getSuppression } from "@/lib/contacts/suppression";
import { setChannelConsent, setPhone, withdrawByPhone } from "@/lib/channels/consent";
import { stopBoss } from "@/lib/queue";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";

const { deleteContact, setStatus, upsertContact } = service;

beforeEach(resetDb);
afterAll(stopBoss);

const by = async (email: string) => (await db.select().from(contacts).where(eq(contacts.email, email)))[0];
async function run(csv: string) {
  const id = await createImport({ fileName: "file.csv", csv, mapping: guessMapping(parseCsvHeader(csv).columns) });
  await runImport(id);
  return (await db.select().from(imports).where(eq(imports.id, id)))[0];
}

test("a column named status is read as the status, not as an extra field", () => {
  expect(guessMapping(["email", "status", "Status", "created_at"])).toEqual({ email: "email", status: "status", Status: "status", created_at: { field: "created_at" } });
});

test("a file exported here keeps unsubscribed, bounced and complained people stopped in a fresh install", async () => {
  const csv = ["email,first_name,status", "ok@example.com,Ok,subscribed", "left@example.com,Left,unsubscribed", "dead@example.com,Dead,Bounced", "spam@example.com,Spam,complained", "wait@example.com,Wait,pending", "odd@example.com,Odd,something else", "blank@example.com,Blank,"].join("\n");
  const row = await run(csv);
  expect(row).toMatchObject({ status: "done", total: 7, added: 6, updated: 0, skipped: 1 });
  expect(row.skipReasons).toEqual({ "Has not confirmed the signup yet": 1 });
  expect((await by("ok@example.com")).status).toBe("subscribed");
  expect((await by("left@example.com")).status).toBe("unsubscribed");
  expect((await by("dead@example.com")).status).toBe("bounced");
  expect((await by("spam@example.com")).status).toBe("complained");
  expect(await by("wait@example.com")).toBeUndefined();
  // A word that is not one of ours may mean anything, so it stays an extra field.
  expect(await by("odd@example.com")).toMatchObject({ status: "subscribed", fields: { status: "something else" } });
  expect((await by("blank@example.com")).status).toBe("subscribed");
  // The list of addresses that must not be mailed knows them too, so adding them again later changes nothing.
  expect((await getSuppression("left@example.com"))?.reason).toBe("unsubscribed");
  expect((await getSuppression("dead@example.com"))?.reason).toBe("bounced");
  expect((await getSuppression("spam@example.com"))?.reason).toBe("complained");
  expect(await getSuppression("ok@example.com")).toBeNull();
  // A status that was understood is not kept as an extra field too.
  expect((await by("left@example.com")).fields).toEqual({});
  expect((await by("ok@example.com")).fields).toEqual({});
});

test("a stopped status in the file also stops a contact who is subscribed here, and never starts one again", async () => {
  await makeContact({ email: "now-left@example.com" });
  const gone = await makeContact({ email: "gone@example.com" });
  await setStatus(gone.id, "unsubscribed");
  const spam = await makeContact({ email: "spam@example.com" });
  await setStatus(spam.id, "complained");
  const bounced = await makeContact({ email: "bounced@example.com" });
  await setStatus(bounced.id, "bounced");
  const quit = await makeContact({ email: "quit@example.com" });
  await setStatus(quit.id, "unsubscribed");
  const row = await run(["email,status", "quit@example.com,complained", "now-left@example.com,unsubscribed", "gone@example.com,subscribed", "spam@example.com,unsubscribed", "bounced@example.com,unsubscribed"].join("\n"));
  expect(row).toMatchObject({ added: 0, updated: 5, skipped: 0 });
  expect((await by("now-left@example.com")).status).toBe("unsubscribed");
  expect((await getSuppression("now-left@example.com"))?.reason).toBe("unsubscribed");
  expect((await by("gone@example.com")).status).toBe("unsubscribed");
  expect((await by("spam@example.com")).status).toBe("complained");
  expect((await getSuppression("spam@example.com"))?.reason).toBe("complained");
  // A spam report is the strongest: it counts also for someone who had only unsubscribed.
  expect((await by("quit@example.com")).status).toBe("complained");
  expect((await getSuppression("quit@example.com"))?.reason).toBe("complained");
  // Otherwise the reason this install already knows stays.
  expect((await by("bounced@example.com")).status).toBe("bounced");
  expect((await getSuppression("bounced@example.com"))?.reason).toBe("bounced");
});

test("an exported file imported into an empty install brings back statuses, phone numbers, consent and numbers in extra fields", async () => {
  const a = (await upsertContact({ email: "a@example.com", fields: { balance: "-12", note: "=SUM(1)" } })).contact;
  await setPhone(a.id, "+353861234567");
  await setChannelConsent(a.id, "sms", true);
  const b = (await upsertContact({ email: "b@example.com" })).contact;
  await setPhone(b.id, "+353861234568");
  await setChannelConsent(b.id, "whatsapp", true);
  await setStatus(b.id, "unsubscribed");
  let csv = "";
  for await (const part of exportContacts(null)) csv += part;
  expect(csv).toContain("'+353861234567");

  await resetDb();
  const row = await run(csv);
  expect(row).toMatchObject({ added: 2, skipped: 0 });
  expect(row.skipReasons).toEqual({});
  expect(await by("a@example.com")).toMatchObject({ status: "subscribed", phone: "+353861234567", smsConsentAt: expect.any(Date), whatsappConsentAt: null, fields: expect.objectContaining({ balance: "-12", note: "=SUM(1)" }) });
  expect(await by("b@example.com")).toMatchObject({ status: "unsubscribed", phone: "+353861234568", smsConsentAt: null, whatsappConsentAt: expect.any(Date) });
});

test("a phone cell that is not a full number is counted in the result", async () => {
  const row = await run(["email,phone,sms_consent", "a@example.com,0861234567,yes", "b@example.com,,yes", "c@example.com,+353861234569,yes"].join("\n"));
  expect(row).toMatchObject({ added: 3, skipped: 0 });
  expect(row.skipReasons).toEqual({ "Phone number left out, not a full number with country code": 1 });
  expect(await by("a@example.com")).toMatchObject({ phone: null, smsConsentAt: null });
});

test("a different phone number in the file leaves the stored number and its consent alone", async () => {
  const kept = await makeContact({ email: "kept@example.com" });
  await setPhone(kept.id, "+353861110000");
  await setChannelConsent(kept.id, "sms", true);
  await setChannelConsent(kept.id, "whatsapp", true);
  const before = await by("kept@example.com");
  const yes = await makeContact({ email: "yes@example.com" });
  await setPhone(yes.id, "+353861110001");
  await setChannelConsent(yes.id, "sms", true);
  const same = await makeContact({ email: "same@example.com" });
  await setPhone(same.id, "+353861110002");
  await makeContact({ email: "none@example.com" });

  const row = await run(
    ["email,first_name,phone,sms_consent", "kept@example.com,Kept,+353 86 999 0000,", "yes@example.com,Yes,+353869990001,yes", "same@example.com,Same,+353 86 111 0002,yes", "none@example.com,None,+353861110003,yes"].join("\n"),
  );
  expect(row).toMatchObject({ added: 0, updated: 4, skipped: 0 });
  expect(row.skipReasons).toEqual({ "Phone number kept, the file has a different one": 2, "Agreement to texts not changed, the number was already here": 1 });
  expect(await by("kept@example.com")).toMatchObject({ firstName: "Kept", phone: "+353861110000", smsConsentAt: before.smsConsentAt, whatsappConsentAt: before.whatsappConsentAt });
  // Saying yes for another number does not replace the stored one either.
  expect(await by("yes@example.com")).toMatchObject({ phone: "+353861110001", smsConsentAt: expect.any(Date), whatsappConsentAt: null });
  // The number was here without consent: they may have taken it back by replying STOP.
  expect(await by("same@example.com")).toMatchObject({ phone: "+353861110002", smsConsentAt: null });
  expect(await by("none@example.com")).toMatchObject({ phone: "+353861110003", smsConsentAt: expect.any(Date) });
});

const exported = async () => {
  let csv = "";
  for await (const part of exportContacts(null)) csv += part;
  return csv;
};
const ALREADY = "Agreement to texts not changed, the number was already here";

test("someone who replied STOP stays stopped when a file exported before that is imported again", async () => {
  const a = await makeContact({ email: "a@example.com" });
  await setPhone(a.id, "+353861234567");
  await setChannelConsent(a.id, "sms", true);
  await setChannelConsent(a.id, "whatsapp", true);
  const csv = await exported();
  await withdrawByPhone("+353861234567", "sms");
  const agreedAt = (await by("a@example.com")).whatsappConsentAt;

  const row = await run(csv);
  expect(row).toMatchObject({ added: 0, updated: 1, skipped: 0 });
  expect(await by("a@example.com")).toMatchObject({ phone: "+353861234567", smsConsentAt: null, whatsappConsentAt: agreedAt });
  expect(row.skipReasons).toEqual({ [ALREADY]: 1 });
  // Nothing to say when the file asks for what is already so.
  await withdrawByPhone("+353861234567", "whatsapp");
  await setChannelConsent(a.id, "sms", true);
  await setChannelConsent(a.id, "whatsapp", true);
  expect((await run(csv)).skipReasons).toEqual({});
});

test("a number that replied STOP stays stopped under another address in the file too", async () => {
  const a = await makeContact({ email: "a@example.com" });
  await setPhone(a.id, "+353861234567");
  await setChannelConsent(a.id, "sms", true);
  await withdrawByPhone("+353861234567", "sms");
  const row = await run(["email,phone,sms_consent", "work@example.com,+353 86 123 4567,yes", "other@example.com,+353861234568,yes", "partner@example.com,+353861234568,yes"].join("\n"));
  expect(await by("work@example.com")).toMatchObject({ phone: "+353861234567", smsConsentAt: null });
  expect(row.skipReasons).toEqual({ [ALREADY]: 1 });
  // Two people in the file who share a phone and both said yes.
  expect(await by("other@example.com")).toMatchObject({ smsConsentAt: expect.any(Date) });
  expect(await by("partner@example.com")).toMatchObject({ smsConsentAt: expect.any(Date) });
});

const BEFORE = "Agreement to texts left out, this person or number was here before";
/** Agreed to texts, was exported, and replied STOP to one. */
async function stoppedAfterExport() {
  const a = await makeContact({ email: "a@example.com" });
  await setPhone(a.id, "+353861234567");
  await setChannelConsent(a.id, "sms", true);
  const csv = await exported();
  return { a, csv, stop: () => withdrawByPhone("+353861234567", "sms") };
}

test("a STOP holds when the number was taken off the contact before the old file is imported", async () => {
  const { a, csv, stop } = await stoppedAfterExport();
  await db.insert(messages).values({ contactId: a.id, channel: "sms", to: "+353861234567", body: "Hi" });
  await stop();
  await setPhone(a.id, "");
  const row = await run(csv);
  expect(await by("a@example.com")).toMatchObject({ phone: "+353861234567", smsConsentAt: null });
  expect(row.skipReasons).toEqual({ [BEFORE]: 1 });
});

test("a STOP to a text campaign holds for the number under another address too", async () => {
  const { a, stop } = await stoppedAfterExport();
  const c = await createCampaign("Text");
  await db.insert(sends).values({ campaignId: c.id, contactId: a.id, email: "a@example.com", phone: "+353861234567", status: "sent" });
  await stop();
  await setPhone(a.id, "+353861234599");
  const row = await run("email,phone,sms_consent\nwork@example.com,+353861234567,yes\nnew@example.com,+353861234568,yes\n");
  expect(await by("work@example.com")).toMatchObject({ phone: "+353861234567", smsConsentAt: null });
  expect(await by("new@example.com")).toMatchObject({ smsConsentAt: expect.any(Date) });
  expect(row.skipReasons).toEqual({ [BEFORE]: 1 });
});

test.each([["a text", "+353861234567"], ["an email", null]])("a STOP holds when the contact was deleted before the old file is imported, known by %s they got", async (_, phone) => {
  const { a, csv, stop } = await stoppedAfterExport();
  const c = await createCampaign("News");
  await db.insert(sends).values({ campaignId: c.id, contactId: a.id, email: "a@example.com", phone, status: "sent" });
  await stop();
  await deleteContact(a.id);
  const row = await run(csv);
  expect(await by("a@example.com")).toMatchObject({ status: "subscribed", phone: "+353861234567", smsConsentAt: null });
  expect(row.skipReasons).toEqual({ [BEFORE]: 1 });
});

test("a STOP that arrives while a file is being imported counts for the rows after it", async () => {
  const { stop } = await stoppedAfterExport();
  const spy = vi.spyOn(service, "upsertContact").mockImplementationOnce(async (input) => {
    await stop();
    return upsertContact(input);
  });
  try {
    const row = await run("email,phone,sms_consent\nfirst@example.com,,\nwork@example.com,+353861234567,yes\n");
    expect(spy).toHaveBeenCalledTimes(2);
    expect(await by("work@example.com")).toMatchObject({ phone: "+353861234567", smsConsentAt: null });
    expect(row.skipReasons).toEqual({ [ALREADY]: 1 });
  } finally {
    vi.restoreAllMocks();
  }
});

test("of two people in the file who share a phone, a yes from the second does not count when the first gave none", async () => {
  const row = await run("email,phone,sms_consent\na@example.com,+353861234567,\nb@example.com,+353861234567,yes\n");
  expect(await by("b@example.com")).toMatchObject({ phone: "+353861234567", smsConsentAt: null });
  expect(row.skipReasons).toEqual({ [ALREADY]: 1 });
});

test("a buyer known only from an order stays that when an export is imported again", async () => {
  await upsertContact({ email: "buyer@example.com", customerOnly: true });
  await upsertContact({ email: "bad@example.com", customerOnly: true });
  const csv = (await exported()).replace("buyer@example.com,", "buyer@example.com,Mila").replace(/(bad@example\.com.*?)unsubscribed/, "$1bounced");
  const row = await run(csv);
  // The file cannot say whether they left a list or only bought something, so the owner is told.
  expect(row).toMatchObject({ skipped: 0, skipReasons: { "Unsubscribed in the file, but only a buyer here: not put on the do-not-email list": 1 } });
  expect(await by("buyer@example.com")).toMatchObject({ firstName: "Mila", status: "unsubscribed", customerOnly: true });
  expect(await getSuppression("buyer@example.com")).toBeNull();
  // An address that does not work stops order emails too.
  expect(await by("bad@example.com")).toMatchObject({ status: "bounced", customerOnly: false });
});

test("a row that still waits for a confirmation updates someone who is here, and adds nobody", async () => {
  await makeContact({ email: "here@example.com" });
  await upsertContact({ email: "buyer@example.com", customerOnly: true });
  const row = await run(["email,first_name,status", "here@example.com,Mila,pending", "buyer@example.com,Ana,pending", "new@example.com,Iva,pending"].join("\n"));
  expect(row).toMatchObject({ added: 0, updated: 1, skipped: 2, skipReasons: { "Has not confirmed the signup yet": 2 } });
  expect(await by("here@example.com")).toMatchObject({ firstName: "Mila", status: "subscribed" });
  expect(await by("buyer@example.com")).toMatchObject({ customerOnly: true });
  expect(await by("new@example.com")).toBeUndefined();
});

test("of two status columns the strongest stop counts, and otherwise the first", async () => {
  const csv = ["email,status,status", "a@example.com,complained,unsubscribed", "b@example.com,unsubscribed,complained", "c@example.com,subscribed,pending", "d@example.com,pending,subscribed", "e@example.com,subscribed,unsubscribed"].join("\n");
  const row = await run(csv);
  expect(row).toMatchObject({ added: 4, skipped: 1 });
  expect((await by("a@example.com")).status).toBe("complained");
  expect((await by("b@example.com")).status).toBe("complained");
  expect((await by("c@example.com")).status).toBe("subscribed");
  expect(await by("d@example.com")).toBeUndefined();
  expect((await by("e@example.com")).status).toBe("unsubscribed");
});

test("a list of people who must not be emailed does not make a webhook call for each of them", async () => {
  await makeContact({ email: "a@example.com" });
  await makeContact({ email: "b@example.com" });
  await db.insert(webhookEndpoints).values({ url: "https://example.com/hook", secret: "s", events: ["contact.unsubscribed"] });
  await run("email,status\na@example.com,unsubscribed\n");
  expect((await by("a@example.com")).status).toBe("unsubscribed");
  expect(await db.select().from(webhookDeliveries)).toHaveLength(0);
  // Outside an import it does.
  await setStatus((await by("b@example.com")).id, "unsubscribed");
  expect(await db.select().from(webhookDeliveries)).toHaveLength(1);
});
