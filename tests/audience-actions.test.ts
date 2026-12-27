import { afterAll, beforeEach, expect, test, vi } from "vitest";

const auth = vi.hoisted(() => ({ signedIn: true, role: "owner" }));
vi.mock("@/lib/session", () => ({
  requireUser: async (permission: Permission) => {
    if (!auth.signedIn) throw new Error("NEXT_REDIRECT");
    if (!can(auth.role, permission)) throw new Error("NOT_ALLOWED");
    return { id: "u1", email: `${auth.role}@example.com`, name: "Someone", role: auth.role };
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {} }) }));

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { imports } from "@/db/schema";
import { setChannelConsent, setPhone, stoppedChannels, withdrawByPhone } from "@/lib/channels/consent";
import { stopBoss } from "@/lib/queue";
import { can, type Permission, type Role } from "@/lib/roles";
import { getContact, setStatus, upsertContact } from "@/lib/contacts/service";
import { resetDb } from "./helpers/db";

// Other test files share this module cache (isolate: false) and may have loaded these with the real
// session. Load them again, after the mocks above.
vi.resetModules();
const { changeStatus, previewCount, removeContact, saveChannels, saveContact, saveFilter } = await import("@/app/(app)/audience/actions");
const { ContactEditor } = await import("@/app/(app)/audience/[id]/contact-editor");
const { RoleProvider } = await import("@/components/role");
const { boxesFor } = await import("@/app/(app)/audience/[id]/number-boxes");
const { startImport } = await import("@/app/(app)/audience/import/actions");
afterAll(stopBoss);

beforeEach(async () => {
  auth.signedIn = true;
  auth.role = "owner";
  await resetDb();
});

const form = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};

test("saveContact refuses an invalid address and saves a valid one with tags", async () => {
  expect(await saveContact(undefined, form({ email: "nope" }))).toEqual({ error: "Enter a valid email address." });
  const r = await saveContact(undefined, form({ email: "Aoife@Example.com", firstName: "Aoife", tags: "vip, tea" }));
  expect(r).toMatchObject({ ok: true });
  const c = await getContact((r as { id: string }).id);
  expect(c).toMatchObject({ email: "aoife@example.com", firstName: "Aoife", tags: ["tea", "vip"] });
});

test("changeStatus to subscribed on a complained contact returns the plain message", async () => {
  const { contact } = await upsertContact({ email: "a@example.com" });
  await setStatus(contact.id, "complained");
  expect(await changeStatus(contact.id, "subscribed")).toEqual({ error: "A contact who reported spam cannot be re-subscribed." });
});

test("saveFilter validates the name and the filter; previewCount counts recipients", async () => {
  await upsertContact({ email: "a@example.com", tags: ["vip"] });
  await upsertContact({ email: "b@example.com" });
  const f = { version: 1 as const, match: "all" as const, conditions: [{ type: "tag" as const, op: "has" as const, tag: "vip" }] };
  expect(await saveFilter({ name: " ", filter: f })).toEqual({ error: "Give the filter a name." });
  expect(await saveFilter({ name: "Bad", filter: { match: "all" } })).toEqual({ error: "This filter is not valid." });
  expect(await saveFilter({ name: "VIPs", filter: f })).toMatchObject({ ok: true });
  expect(await previewCount(f)).toBe(1);
});

test("every action refuses when signed out", async () => {
  const { contact } = await upsertContact({ email: "a@example.com" });
  auth.signedIn = false;
  await expect(saveContact(undefined, form({ email: "b@example.com" }))).rejects.toThrow();
  await expect(removeContact(contact.id)).rejects.toThrow();
  await expect(changeStatus(contact.id, "unsubscribed")).rejects.toThrow();
  await expect(previewCount(null)).rejects.toThrow();
  expect(await getContact(contact.id)).not.toBeNull();
});

test("an editor can unsubscribe someone, but not put them back on the list", async () => {
  const { contact } = await upsertContact({ email: "a@example.com" });
  const { contact: waiting } = await upsertContact({ email: "b@example.com", pending: true });
  auth.role = "editor";
  expect(await changeStatus(contact.id, "unsubscribed")).toEqual({ ok: true });
  await expect(changeStatus(contact.id, "subscribed")).rejects.toThrow("NOT_ALLOWED");
  await expect(changeStatus(waiting.id, "subscribed")).rejects.toThrow("NOT_ALLOWED");
  expect((await getContact(contact.id))!.status).toBe("unsubscribed");
  auth.role = "admin";
  expect(await changeStatus(contact.id, "subscribed")).toEqual({ ok: true });
  expect((await getContact(contact.id))!.status).toBe("subscribed");
});

test("the buttons that put someone back on the list show only for who may use them", () => {
  const page = (role: Role, status: string) => {
    const contact = { id: "c1", email: "a@example.com", firstName: "", lastName: "", tags: [], status, customerOnly: false, fields: {} };
    return renderToStaticMarkup(createElement(RoleProvider, { role, children: createElement(ContactEditor, { contact }) }));
  };
  for (const [status, button] of [["unsubscribed", ">Re-subscribe<"], ["pending", ">Subscribe without confirmation<"]]) {
    expect(page("owner", status)).toContain(button);
    expect(page("editor", status)).not.toContain(button);
  }
  expect(page("editor", "subscribed")).toContain(">Unsubscribe<");
});

const PHONE = "+353861234567";
const REFUSED = "This number took its agreement to texts back. Only the owner or an admin can tick this again.";

test("the owner's tick ends a STOP; an editor's does not", async () => {
  const { contact } = await upsertContact({ email: "a@example.com" });
  await setPhone(contact.id, PHONE);
  await setChannelConsent(contact.id, "sms", true);
  await withdrawByPhone(PHONE, "sms");
  const off = { sms: false, whatsapp: false };
  auth.role = "editor";
  expect(await saveChannels({ id: contact.id, phone: "+353 86 123 4567", sms: true, whatsapp: false, seen: off })).toEqual({ error: REFUSED });
  // Nor by giving the number to someone else. Refused before anything is written.
  const { contact: other } = await upsertContact({ email: "b@example.com" });
  expect(await saveChannels({ id: other.id, phone: PHONE, sms: true, whatsapp: true, seen: off })).toEqual({ error: REFUSED });
  expect((await getContact(other.id))!.phone).toBeNull();
  // The other channel was never stopped.
  expect(await saveChannels({ id: contact.id, phone: PHONE, sms: false, whatsapp: true, seen: off })).toMatchObject({ ok: true });
  expect(await getContact(contact.id)).toMatchObject({ smsConsentAt: null, whatsappConsentAt: expect.any(Date) });
  auth.role = "owner";
  expect(await saveChannels({ id: contact.id, phone: PHONE, sms: true, whatsapp: true, seen: { sms: false, whatsapp: true } })).toMatchObject({ ok: true });
  expect((await getContact(contact.id))!.smsConsentAt).toBeInstanceOf(Date);
});

test("a box left alone in the dialog does not undo a STOP that came in meanwhile", async () => {
  const { contact } = await upsertContact({ email: "a@example.com" });
  await setPhone(contact.id, PHONE);
  await setChannelConsent(contact.id, "sms", true);
  const seen = { sms: true, whatsapp: false };
  await withdrawByPhone(PHONE, "sms");
  expect(await saveChannels({ id: contact.id, phone: PHONE, sms: true, whatsapp: true, seen })).toMatchObject({ ok: true });
  expect(await getContact(contact.id)).toMatchObject({ smsConsentAt: null, whatsappConsentAt: expect.any(Date) });
  // For a new number every tick counts.
  expect(await saveChannels({ id: contact.id, phone: "+353861234568", sms: true, whatsapp: false, seen })).toMatchObject({ ok: true });
  expect(await getContact(contact.id)).toMatchObject({ phone: "+353861234568", smsConsentAt: expect.any(Date), whatsappConsentAt: null });
});

test("a tick that was there for the old number does not end the new number's STOP", async () => {
  const NEW = "+353861234569";
  const { contact } = await upsertContact({ email: "a@example.com" });
  await setPhone(contact.id, PHONE);
  await setChannelConsent(contact.id, "sms", true);
  await withdrawByPhone(NEW, "sms");
  // Nobody touched the box: it still speaks of the old number.
  const left = await saveChannels({ id: contact.id, phone: NEW, sms: true, whatsapp: false, seen: { sms: true, whatsapp: false } });
  expect(left).toEqual({ error: "This number took its agreement to texts back. Tick the box again only if they agreed since then.", untick: ["sms"] });
  expect(await getContact(contact.id)).toMatchObject({ phone: PHONE, smsConsentAt: expect.any(Date) });
  expect(await stoppedChannels(NEW)).toEqual(["sms"]);
  // Ticked for the new number, by the owner.
  expect(await saveChannels({ id: contact.id, phone: NEW, sms: true, whatsapp: false, seen: { sms: false, whatsapp: false } })).toMatchObject({ ok: true });
  expect(await getContact(contact.id)).toMatchObject({ phone: NEW, smsConsentAt: expect.any(Date) });
  expect(await stoppedChannels(NEW)).toEqual([]);
});

test("the dialog clears the boxes as soon as the number is another one", () => {
  const contact = { phone: "+353861234567", sms: "2026-12-01", whatsapp: null };
  const none = { sms: false, whatsapp: false };
  const agreed = { sms: true, whatsapp: false };
  expect(boxesFor(contact, "+353861234567", "+35386123456")).toEqual(none);
  // Written another way it is the same number, so the boxes stay as they are.
  expect(boxesFor(contact, "+353861234567", "+353 86 123 4567")).toBeNull();
  // Back at the number they agreed for.
  expect(boxesFor(contact, "+35386123456", "+353861234567")).toEqual(agreed);
  expect(boxesFor(contact, "+35386123456", "00353 86 123-4567")).toEqual(agreed);
  // A box ticked before there was any number was ticked for the one typed next.
  expect(boxesFor({ phone: null, sms: null, whatsapp: null }, "", "+3")).toBeNull();
  expect(boxesFor({ phone: null, sms: null, whatsapp: null }, "+3", "+35")).toBeNull();
});

test("an import keeps who started it and when they confirmed consent", async () => {
  auth.role = "editor";
  const file = { fileName: "June.csv", csv: "email\na@example.com\n", mapping: { email: "email" as const } };
  expect(await startImport({ ...file, consent: false })).toHaveProperty("error");
  const r = await startImport({ ...file, consent: true });
  const [row] = await db.select().from(imports).where(eq(imports.id, (r as { id: string }).id));
  expect(row).toMatchObject({ fileName: "June.csv", startedBy: "editor@example.com", consentAt: expect.any(Date) });
});
