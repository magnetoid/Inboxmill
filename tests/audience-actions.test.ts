import { beforeEach, expect, test, vi } from "vitest";

const auth = vi.hoisted(() => ({ signedIn: true }));
vi.mock("@/lib/session", () => ({
  requireUser: async () => {
    if (!auth.signedIn) throw new Error("NEXT_REDIRECT");
    return { id: "u1", email: "owner@example.com", name: "Owner", role: "owner" };
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { getContact, setStatus, upsertContact } from "@/lib/contacts/service";
import { resetDb } from "./helpers/db";

// Other test files share this module cache (isolate: false) and may have loaded these with the real
// session. Load them again, after the mocks above.
vi.resetModules();
const { changeStatus, previewCount, removeContact, saveContact, saveFilter } = await import("@/app/(app)/audience/actions");

beforeEach(async () => {
  auth.signedIn = true;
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
