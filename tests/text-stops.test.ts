// A number that took its agreement to texts back stays stopped, whatever happens to the contact, until the person or the owner says yes again.
import { afterAll, beforeEach, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { PATCH } from "@/app/api/v1/[...path]/route";
import { db } from "@/db";
import { contacts, imports, textStops } from "@/db/schema";
import { setChannelConsent, setPhone, withdrawByPhone } from "@/lib/channels/consent";
import { createImport, guessMapping, parseCsvHeader, runImport } from "@/lib/contacts/import";
import { deleteContact, setStatus } from "@/lib/contacts/service";
import { keyedHash } from "@/lib/crypto";
import { createKey } from "@/lib/mcp/keys";
import { stopBoss } from "@/lib/queue";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { call, connect } from "./helpers/mcp";

beforeEach(resetDb);
afterAll(stopBoss);

const NUMBER = "+353861234567";
const TOOK_BACK = "Agreement to texts left out, this number took it back before";
const by = async (email: string) => (await db.select().from(contacts).where(eq(contacts.email, email)))[0];
const stops = async () => (await db.select().from(textStops)).map((s) => `${s.channel} ${s.phoneHash}`).sort();
const stopOf = (channel: string, phone = NUMBER) => `${channel} ${keyedHash("phone", phone)}`;
async function run(csv: string) {
  const id = await createImport({ fileName: "file.csv", csv, mapping: guessMapping(parseCsvHeader(csv).columns) });
  await runImport(id);
  return (await db.select().from(imports).where(eq(imports.id, id)))[0];
}
async function agreed(email: string, phone = NUMBER, channels: ("sms" | "whatsapp")[] = ["sms"]) {
  const c = await makeContact({ email });
  await setPhone(c.id, phone);
  for (const ch of channels) expect(await setChannelConsent(c.id, ch, true)).toEqual({ ok: true });
  return c;
}

test("a STOP is written down as a hash, also when no contact has the number", async () => {
  await withdrawByPhone(NUMBER, "sms");
  await withdrawByPhone(NUMBER, "sms");
  expect(await stops()).toEqual([stopOf("sms")]);
  expect(JSON.stringify(await db.select().from(textStops))).not.toContain("86123");
  const row = await run(`email,phone,sms_consent,whatsapp_consent\na@example.com,${NUMBER},yes,yes\nb@example.com,+353861234568,yes,\n`);
  expect(row).toMatchObject({ status: "done", added: 2, skipped: 0 });
  // Only the channel they stopped.
  expect(await by("a@example.com")).toMatchObject({ phone: NUMBER, smsConsentAt: null, whatsappConsentAt: expect.any(Date) });
  expect(await by("b@example.com")).toMatchObject({ smsConsentAt: expect.any(Date) });
  expect(row.skipReasons).toEqual({ [TOOK_BACK]: 1 });
  expect(await stops()).toEqual([stopOf("sms")]);
});

test("a STOP holds after the contact is deleted, under the old and under another address, though nothing was ever sent", async () => {
  const c = await agreed("a@example.com");
  await withdrawByPhone(NUMBER, "sms");
  await deleteContact(c.id);
  await run(`email,phone,sms_consent\nwork@example.com,${NUMBER},yes\n`);
  expect((await by("work@example.com")).smsConsentAt).toBeNull();
  await deleteContact((await by("work@example.com")).id);
  await run(`email,phone,sms_consent\na@example.com,${NUMBER},yes\n`);
  expect((await by("a@example.com")).smsConsentAt).toBeNull();
});

test("agreement taken back on the contact page or by an agent holds the same way, for everyone with that number", async () => {
  const a = await agreed("a@example.com");
  await agreed("b@example.com");
  expect(await setChannelConsent(a.id, "sms", false)).toEqual({ ok: true });
  expect(await stops()).toEqual([stopOf("sms")]);
  expect((await by("a@example.com")).smsConsentAt).toBeNull();
  expect((await by("b@example.com")).smsConsentAt).toBeNull();
});

test("an unticked box for someone who never agreed is not a STOP", async () => {
  const c = await makeContact({ email: "a@example.com" });
  await setPhone(c.id, NUMBER);
  await setChannelConsent(c.id, "sms", false);
  expect(await stops()).toEqual([]);
});

test("the person or the owner saying yes again clears the STOP, for that channel only", async () => {
  const c = await agreed("a@example.com", NUMBER, ["sms", "whatsapp"]);
  await withdrawByPhone(NUMBER, "sms");
  await withdrawByPhone(NUMBER, "whatsapp");
  expect(await setChannelConsent(c.id, "sms", true)).toEqual({ ok: true });
  expect(await stops()).toEqual([stopOf("whatsapp")]);
  const at = (await by("a@example.com")).smsConsentAt;
  expect(at).toBeInstanceOf(Date);
  // Agreeing again keeps the first date.
  await setChannelConsent(c.id, "sms", true);
  expect((await by("a@example.com")).smsConsentAt).toEqual(at);
});

test("a STOP and a yes at the same moment never leave consent next to a STOP", async () => {
  const c = await makeContact({ email: "a@example.com" });
  await setPhone(c.id, NUMBER);
  for (let i = 0; i < 25; i++) {
    const work = [() => withdrawByPhone(NUMBER, "sms"), () => setChannelConsent(c.id, "sms", true), () => setChannelConsent(c.id, "sms", true, { keepStop: true })];
    await Promise.all((i % 2 ? work : work.reverse()).map((f) => f()));
    expect(!!(await by("a@example.com")).smsConsentAt).toBe((await stops()).length === 0);
  }
});

test("an agent cannot turn texts on again for a number that took its agreement back", async () => {
  const agent = await connect((await createKey({ name: "Writer", access: "prepare" })).secret);
  const c = await agreed("a@example.com", NUMBER, ["sms", "whatsapp"]);
  await withdrawByPhone(NUMBER, "sms");
  const again = await call(agent, "update_contact", { id: c.id, first_name: "Mia", sms_consent: true });
  expect(again).toMatchObject({ ok: false, text: expect.stringContaining("took their agreement to SMS back") });
  // Refused before anything is written.
  expect(await by("a@example.com")).toMatchObject({ smsConsentAt: null, firstName: c.firstName });
  // Neither as a new contact, nor on a contact that gets this number.
  const added = await call(agent, "add_contact", { email: "new@example.com", consent: true, phone: "+353 86 123 4567", sms_consent: true });
  expect(added.ok).toBe(false);
  expect(await by("new@example.com")).toBeUndefined();
  const other = await makeContact({ email: "other@example.com" });
  expect((await call(agent, "update_contact", { id: other.id, phone: NUMBER, sms_consent: true })).ok).toBe(false);
  expect((await by("other@example.com")).phone).toBeNull();
  // The rest still works, and what the agent itself took back stays off too.
  expect((await call(agent, "update_contact", { id: c.id, whatsapp_consent: true })).ok).toBe(true);
  expect((await call(agent, "update_contact", { id: c.id, whatsapp_consent: false })).data).toMatchObject({ whatsapp_consent: false });
  expect((await call(agent, "update_contact", { id: c.id, whatsapp_consent: true })).text).toContain("took their agreement to WhatsApp messages back");
  expect(await stops()).toEqual([stopOf("sms"), stopOf("whatsapp")]);
});

test("the REST API refuses the same, and cannot re-subscribe anyone", async () => {
  const { secret } = await createKey({ name: "Shop system", access: "prepare" });
  const c = await agreed("a@example.com");
  await withdrawByPhone(NUMBER, "sms");
  await setStatus(c.id, "unsubscribed");
  const patch = async (body: object) => {
    const req = new Request(`http://localhost:3999/api/v1/contacts/${c.id}`, { method: "PATCH", headers: { "content-type": "application/json", authorization: `Bearer ${secret}` }, body: JSON.stringify(body) });
    const res = await PATCH(req, { params: Promise.resolve({ path: ["contacts", c.id] }) });
    return { status: res.status, body: await res.json() };
  };
  expect(await patch({ sms_consent: true })).toMatchObject({ status: 422, body: { error: expect.stringContaining("took their agreement to SMS back") } });
  await patch({ status: "subscribed" });
  expect(await by("a@example.com")).toMatchObject({ status: "unsubscribed", smsConsentAt: null });
});
