// The shop goes on reporting an order after its buyer was deleted here: their address must not come back.
import { beforeEach, expect, it } from "vitest";
import { db } from "@/db";
import { contacts, flowRuns, flows, orders } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { wooOrder } from "./helpers/woo";
import { deleteContact, upsertContact } from "@/lib/contacts/service";
import { createFlow, updateFlow } from "@/lib/flows/service";
import { storeOrder } from "@/lib/shop/sync";

const gmt = () => new Date(Date.now() - 3600_000).toISOString().slice(0, 19);
const ordered = (status: string) => storeOrder(wooOrder(1, "ana@example.com", { status, date_created_gmt: gmt(), date_modified_gmt: gmt() }));

beforeEach(resetDb);

/** A live flow that makes a contact of every buyer it hears about. */
async function buyersFlow() {
  const f = await createFlow({ name: "On its way", trigger: { type: "order_shipped" } });
  await updateFlow(f.id, { steps: [{ type: "wait", amount: 1, unit: "days" }] });
  await db.update(flows).set({ status: "live", transactional: true });
}

it("keeps the made-up address and makes no contact when the order changes", async () => {
  await buyersFlow();
  const { contact } = await upsertContact({ email: "ana@example.com" });
  await ordered("processing");
  await deleteContact(contact.id);
  const [{ email }] = await db.select().from(orders);
  expect(email).toMatch(/^deleted-/);

  await ordered("completed");
  expect(await db.select().from(orders)).toMatchObject([{ email, contactId: null, status: "completed", stage: "shipped" }]);
  expect(await db.select().from(contacts)).toEqual([]);
});

it("does not join the old order to them when they are added again", async () => {
  await buyersFlow();
  const { contact } = await upsertContact({ email: "ana@example.com" });
  await ordered("processing");
  await deleteContact(contact.id);
  const [{ email }] = await db.select().from(orders);
  await upsertContact({ email: "ana@example.com" });

  await ordered("completed");
  expect(await db.select().from(orders)).toMatchObject([{ email, contactId: null }]);
  expect(await db.select().from(flowRuns)).toEqual([]);
});

it("still follows a changed address of a buyer who was not deleted", async () => {
  await ordered("processing");
  await storeOrder(wooOrder(1, "new@example.com", { status: "completed", date_created_gmt: gmt(), date_modified_gmt: gmt() }));
  expect((await db.select().from(orders)).map((o) => o.email)).toEqual(["new@example.com"]);
});

it("a real address that starts with 'deleted-' is a buyer like any other", async () => {
  await buyersFlow();
  const real = "deleted-sales@example.com";
  await storeOrder(wooOrder(1, "first@example.com", { status: "processing", date_created_gmt: gmt(), date_modified_gmt: gmt() }));
  await storeOrder(wooOrder(1, real, { status: "processing", date_created_gmt: gmt(), date_modified_gmt: gmt() }));
  await storeOrder(wooOrder(1, real, { status: "completed", date_created_gmt: gmt(), date_modified_gmt: gmt() }));
  expect((await db.select().from(contacts)).map((c) => c.email)).toEqual([real]);
  expect(await db.select().from(flowRuns)).toHaveLength(1);
  await storeOrder(wooOrder(1, "later@example.com", { status: "completed", date_created_gmt: gmt(), date_modified_gmt: gmt() }));
  expect((await db.select().from(orders)).map((o) => o.email)).toEqual(["later@example.com"]);
});
