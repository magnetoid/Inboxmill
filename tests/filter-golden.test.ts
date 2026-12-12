import { readFileSync, writeFileSync } from "node:fs";
import { PgDialect } from "drizzle-orm/pg-core";
import { expect, test } from "vitest";
import { filterToSql, parseFilter, type Condition, type Filter } from "@/lib/contacts/filter";
import { describeFilter } from "@/lib/contacts/filter-types";

// Every kind of filter that could be saved before segments v2 (13 December 2026). Its SQL and its words must stay as they were:
// a change here means saved filters, live flows and scheduled campaigns now pick other people.
const OLD: Condition[] = [
  { type: "field", field: "email", op: "contains", value: "a_b%" },
  { type: "field", field: "First_Name", op: "equals", value: "Ana" },
  { type: "field", field: "country", op: "not_equals", value: "IE" },
  { type: "field", field: "plan", op: "is_set" },
  { type: "field", field: "plan", op: "is_not_set" },
  { type: "tag", op: "has", tag: "VIP" },
  { type: "tag", op: "has_not", tag: "vip" },
  { type: "orders", op: "at_least", count: 2 },
  { type: "orders", op: "at_most", count: 0, days: 90 },
  { type: "orders", op: "exactly", count: 1, days: 30 },
  { type: "spent", op: "at_least", amount: 99.5 },
  { type: "spent", op: "at_most", amount: 10, days: 365 },
  { type: "bought", op: "has", product: "7", name: "Teapot" },
  { type: "bought", op: "has_not", product: "7", days: 60 },
  { type: "visited", op: "has", days: 7 },
  { type: "visited", op: "has_not", days: 30 },
  { type: "viewed_product", op: "has", text: "sencha", days: 14 },
  { type: "viewed_product", op: "has_not", text: "sencha", days: 14 },
  { type: "email", op: "opened", days: 30 },
  { type: "email", op: "clicked", days: 30 },
  { type: "email", op: "not_opened", days: 30 },
  { type: "added", op: "within", days: 7 },
  { type: "added", op: "before", days: 7 },
  { type: "quiet", op: "is" },
  { type: "quiet", op: "is_not" },
  { type: "churn_risk", risk: "high" },
  { type: "customer_group", group: "at_risk" },
  { type: "next_order", days: 14 },
  { type: "expected_spend", min: 100 },
];
const one = (c: Condition): Filter => ({ version: 1, match: "all", conditions: [c] });
const FILTERS: Filter[] = [
  { version: 1, match: "all", conditions: [] },
  ...OLD.map(one),
  { version: 1, match: "any", conditions: [OLD[5], { version: 1, match: "all", conditions: [OLD[7], { version: 1, match: "any", conditions: [OLD[0], OLD[24]] }] }] },
];
const FILE = "tests/golden/filters.json";

test("filters saved before segments v2 pick the same people and read the same", async () => {
  const now = [];
  for (const f of FILTERS) {
    const q = new PgDialect().sqlToQuery(await filterToSql(parseFilter(JSON.parse(JSON.stringify(f)))));
    now.push({ filter: f, words: describeFilter(f), sql: q.sql, params: q.params });
  }
  if (process.env.WRITE_GOLDEN) writeFileSync(FILE, `${JSON.stringify(now, null, 1)}\n`);
  expect(JSON.parse(JSON.stringify(now))).toEqual(JSON.parse(readFileSync(FILE, "utf8")));
});
