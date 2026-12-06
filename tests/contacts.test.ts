import { beforeEach, expect, test } from "vitest";
import {
  deleteContact,
  getContact,
  isSuppressed,
  listContacts,
  normalizeEmail,
  setStatus,
  setTags,
  upsertContact,
} from "@/lib/contacts/service";
import { resetDb } from "./helpers/db";

beforeEach(resetDb);

test("email is normalised and unique", async () => {
  const a = await upsertContact({ email: "  Aoife@Example.COM " });
  const b = await upsertContact({ email: "aoife@example.com", firstName: "Aoife" });
  expect(a.outcome).toBe("added");
  expect(b.outcome).toBe("updated");
  expect(b.contact.id).toBe(a.contact.id);
  expect(b.contact.firstName).toBe("Aoife");
  expect(b.contact.email).toBe("aoife@example.com");
});

test("upsert never re-subscribes", async () => {
  const { contact } = await upsertContact({ email: "a@example.com" });
  await setStatus(contact.id, "unsubscribed");
  const again = await upsertContact({ email: "a@example.com", firstName: "A" });
  expect(again.contact.status).toBe("unsubscribed");
});

test("suppression survives delete and re-add", async () => {
  const { contact } = await upsertContact({ email: "a@example.com" });
  await setStatus(contact.id, "bounced");
  await deleteContact(contact.id);
  expect(await getContact(contact.id)).toBeNull();
  expect(await isSuppressed("A@example.com")).toBe(true);
  const back = await upsertContact({ email: "a@example.com" });
  expect(back.outcome).toBe("added");
  expect(back.contact.status).toBe("bounced");
});

test("owner can re-subscribe unsubscribed and bounced, never complained", async () => {
  const { contact: a } = await upsertContact({ email: "a@example.com" });
  await setStatus(a.id, "unsubscribed");
  await expect(setStatus(a.id, "subscribed")).rejects.toThrow();
  await setStatus(a.id, "subscribed", { byOwner: true });
  expect((await getContact(a.id))!.status).toBe("subscribed");
  expect(await isSuppressed("a@example.com")).toBe(false);

  const { contact: b } = await upsertContact({ email: "b@example.com" });
  await setStatus(b.id, "complained");
  await expect(setStatus(b.id, "subscribed", { byOwner: true })).rejects.toThrow("A contact who reported spam cannot be re-subscribed.");
  expect(await isSuppressed("b@example.com")).toBe(true);
});

test("normalizeEmail rejects bad input", () => {
  expect(normalizeEmail("not-an-email")).toBeNull();
  expect(normalizeEmail("")).toBeNull();
  expect(normalizeEmail("a@b")).toBeNull();
  expect(normalizeEmail("a b@example.com")).toBeNull();
  expect(normalizeEmail(" X@Example.com ")).toBe("x@example.com");
});

test("upsert with an invalid email throws", async () => {
  await expect(upsertContact({ email: "nope" })).rejects.toThrow("Enter a valid email address.");
});

test("tags are set, replaced and listed; search finds by name and email", async () => {
  const { contact } = await upsertContact({ email: "aoife@example.com", firstName: "Aoife", tags: ["vip", "tea"] });
  await upsertContact({ email: "jonas@example.com", firstName: "Jonas" });
  let page = await listContacts({ page: 1, pageSize: 50 });
  expect(page.total).toBe(2);
  expect(page.rows.find((r) => r.id === contact.id)!.tags.sort()).toEqual(["tea", "vip"]);
  await setTags(contact.id, ["vip"]);
  page = await listContacts({ search: "AOIF", page: 1, pageSize: 50 });
  expect(page.rows.map((r) => r.email)).toEqual(["aoife@example.com"]);
  expect(page.rows[0].tags).toEqual(["vip"]);
  page = await listContacts({ search: "jonas@", page: 1, pageSize: 50 });
  expect(page.total).toBe(1);
});
