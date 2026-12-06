import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { imports } from "@/db/schema";
import { createImport, guessMapping, parseCsvHeader, runImport } from "@/lib/contacts/import";
import { getContact, listContacts, setStatus, upsertContact } from "@/lib/contacts/service";
import { resetDb } from "./helpers/db";

beforeEach(resetDb);
const messy = readFileSync(path.join(__dirname, "fixtures/messy.csv"), "utf8");

test("parseCsvHeader strips the BOM and detects the separator", () => {
  const h = parseCsvHeader(messy);
  expect(h.columns).toEqual(["E-mail", "First name", "Last name", "Tags", "Country"]);
  expect(h.sample[0][2]).toBe("Brennan, Jr");
  expect(h.sample.length).toBeLessThanOrEqual(5);
});

test("guessMapping recognises common headers", () => {
  expect(guessMapping(["E-mail", "First name", "Surname", "TAGS", "Country", "firstname"])).toEqual({
    "E-mail": "email",
    "First name": "firstName",
    Surname: "lastName",
    TAGS: "tags",
    Country: { field: "Country" },
    firstname: "firstName",
  });
});

test("messy file imports cleanly", async () => {
  const id = await createImport({ fileName: "messy.csv", csv: messy, mapping: guessMapping(parseCsvHeader(messy).columns) });
  await runImport(id);
  const [row] = await db.select().from(imports).where(eq(imports.id, id));
  expect(row).toMatchObject({ status: "done", total: 6, added: 3, updated: 1, skipped: 2 });
  expect(row.skipReasons).toEqual({ "Not a valid email": 1, "Empty row": 1 });
  const { rows } = await listContacts({ search: "aoife", page: 1, pageSize: 10 });
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ email: "aoife@example.com", firstName: "Aoife", lastName: "Brennan, Jr", fields: { Country: "IE" } });
  expect(rows[0].tags).toEqual(["tea", "vip", "wholesale"]);
});

test("import never re-subscribes a suppressed contact", async () => {
  const { contact } = await upsertContact({ email: "jonas@example.com" });
  await setStatus(contact.id, "unsubscribed");
  const id = await createImport({ fileName: "messy.csv", csv: messy, mapping: guessMapping(parseCsvHeader(messy).columns) });
  await runImport(id);
  expect((await getContact(contact.id))!.status).toBe("unsubscribed");
  const [row] = await db.select().from(imports).where(eq(imports.id, id));
  expect(row).toMatchObject({ added: 2, updated: 2 });
});

test("mapping without an email column is refused", async () => {
  await expect(createImport({ fileName: "x.csv", csv: messy, mapping: { "E-mail": "ignore" } })).rejects.toThrow("Choose which column holds the email address.");
});

test("a file that is too large is refused", async () => {
  const big = "email\n" + "a@example.com\n".repeat(200_001);
  await expect(createImport({ fileName: "big.csv", csv: big, mapping: { email: "email" } })).rejects.toThrow("This file is too large. Split it and import in parts.");
});

test("the worker runs a queued import job", async () => {
  const { startWorker } = await import("@/worker/run");
  const { enqueue, JOBS } = await import("@/lib/queue");
  const stop = await startWorker({ pollSeconds: 0.5 });
  try {
    const id = await createImport({ fileName: "messy.csv", csv: messy, mapping: guessMapping(parseCsvHeader(messy).columns) });
    await enqueue(JOBS.importContacts, { importId: id });
    let status = "";
    for (let i = 0; i < 40 && status !== "done"; i++) {
      await new Promise((r) => setTimeout(r, 250));
      status = (await db.select().from(imports).where(eq(imports.id, id)))[0].status;
    }
    expect(status).toBe("done");
  } finally {
    await stop();
  }
});
