import { beforeEach, expect, test } from "vitest";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { countRecipients, parseFilter, type Filter } from "@/lib/contacts/filter";
import { readFilter } from "@/lib/contacts/filter-schema";
import { listContacts, setStatus, upsertContact } from "@/lib/contacts/service";
import { addSuppression } from "@/lib/contacts/suppression";
import { resetDb } from "./helpers/db";

let ids: Record<string, string> = {};

beforeEach(async () => {
  await resetDb();
  ids = {};
  const seed: { key: string; email: string; fields: Record<string, string>; tags: string[] }[] = [
    { key: "aoife", email: "aoife@example.com", fields: { country: "IE", city: "Dublin" }, tags: ["vip"] },
    { key: "jonas", email: "jonas@example.com", fields: { country: "SE", city: "Malmö" }, tags: ["vip"] },
    { key: "priya", email: "priya@example.com", fields: { country: "GB", city: "Leeds" }, tags: [] },
    { key: "sean", email: "sean@example.com", fields: { country: "ie", city: "Dún Laoghaire" }, tags: ["tea"] },
    { key: "mateo", email: "mateo@example.com", fields: { city: "Valencia" }, tags: [] },
    { key: "hana", email: "hana@example.com", fields: { country: "IE", plan: "" }, tags: ["vip", "tea"] },
  ];
  for (const s of seed) ids[s.key] = (await upsertContact(s)).contact.id;
});

const run = async (f: Filter) => {
  const { rows } = await listContacts({ filter: f, page: 1, pageSize: 100 });
  return rows.map((r) => r.email.split("@")[0]).sort();
};
const F = (match: "all" | "any", conditions: Filter["conditions"]): Filter => ({ version: 1, match, conditions });

test("tag AND field equals (case-insensitive)", async () => {
  expect(await run(F("all", [{ type: "tag", op: "has", tag: "vip" }, { type: "field", field: "country", op: "equals", value: "ie" }]))).toEqual(["aoife", "hana"]);
});

test("ANY of tag or field contains", async () => {
  expect(await run(F("any", [{ type: "tag", op: "has", tag: "tea" }, { type: "field", field: "city", op: "contains", value: "DUB" }]))).toEqual(["aoife", "hana", "sean"]);
});

test("has_not tag and not_equals", async () => {
  expect(await run(F("all", [{ type: "tag", op: "has_not", tag: "vip" }]))).toEqual(["mateo", "priya", "sean"]);
  expect(await run(F("all", [{ type: "field", field: "country", op: "not_equals", value: "IE" }]))).toEqual(["jonas", "mateo", "priya"]);
});

test("is_set / is_not_set treat empty as not set; built-in fields work", async () => {
  expect(await run(F("all", [{ type: "field", field: "country", op: "is_not_set" }]))).toEqual(["mateo"]);
  expect(await run(F("all", [{ type: "field", field: "plan", op: "is_set" }]))).toEqual([]);
  expect(await run(F("all", [{ type: "field", field: "email", op: "contains", value: "an" }]))).toEqual(["hana", "sean"]);
});

test("nested group", async () => {
  const f = F("all", [{ type: "tag", op: "has", tag: "vip" }, F("any", [{ type: "field", field: "country", op: "equals", value: "SE" }, { type: "tag", op: "has", tag: "tea" }])]);
  expect(await run(f)).toEqual(["hana", "jonas"]);
});

test("empty conditions match everyone", async () => {
  expect((await run(F("all", []))).length).toBe(6);
});

test("countRecipients excludes unsubscribed and suppressed", async () => {
  await setStatus(ids.aoife, "unsubscribed");
  await addSuppression("jonas@example.com", "bounced"); // suppressed while contact row still says subscribed
  expect(await countRecipients(null)).toBe(4);
  expect(await countRecipients(F("all", [{ type: "tag", op: "has", tag: "vip" }]))).toBe(1);
});

test("parseFilter rejects bad shapes and deep nesting", () => {
  expect(() => parseFilter({ match: "all" })).toThrow();
  expect(() => parseFilter({ version: 1, match: "all", conditions: [{ type: "field", field: "x", op: "equals" }] })).toThrow();
  const deep = F("all", [F("all", [F("all", [F("all", [])])])]);
  expect(() => parseFilter(deep)).toThrow();
  expect(parseFilter(F("all", [F("any", [])]))).toEqual(F("all", [F("any", [])]));
});

test("values are parameters, never SQL", async () => {
  expect(await run(F("all", [{ type: "field", field: "country'; DROP TABLE contacts;--", op: "equals", value: "'; DROP TABLE contacts;--" }]))).toEqual([]);
  const r = await db.execute(sql`select count(*)::int as n from contacts`);
  expect(r.rows[0].n).toBe(6);
});

test("a filter still being written is unfinished, not an error", () => {
  const done = F("all", [{ type: "tag", op: "has", tag: "vip" }]);
  expect(readFilter(done)).toEqual(done);
  expect(readFilter(F("all", [{ type: "segment", op: "in", segment: "", name: "" }]))).toBeNull();
  expect(readFilter("nonsense")).toBeNull();
});
