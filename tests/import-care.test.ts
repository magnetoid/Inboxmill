// What an import keeps and forgets, the files it reads, and the lists that ask about every contact.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { contacts, imports } from "@/db/schema";
import { createImport, guessMapping, parseCsvHeader, pruneImports, runImport } from "@/lib/contacts/import";
import { exportContacts } from "@/lib/contacts/export";
import * as service from "@/lib/contacts/service";
import { enqueue, JOBS, stopBoss } from "@/lib/queue";
import { runInWorkspace, defaultWorkspace } from "@/lib/workspace/context";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";

const { forgetFieldNames, listContacts, listFieldNames, updateContactDetails, upsertContact } = service;

const clearQueue = () => db.execute(sql`delete from pgboss.job where name = ${JOBS.importContacts}`).catch(() => {});
beforeEach(resetDb);
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await forgetFieldNames();
});
afterAll(async () => {
  await clearQueue();
  await stopBoss();
});

const by = async (email: string) => (await db.select().from(contacts).where(eq(contacts.email, email)))[0];
const row = async (id: string) => (await db.select().from(imports).where(eq(imports.id, id)))[0];
const make = (csv: string, more = {}) => createImport({ fileName: "June fair.csv", csv, mapping: guessMapping(parseCsvHeader(csv).columns), ...more });
async function run(csv: string) {
  const id = await make(csv);
  await runImport(id);
  return row(id);
}

describe("files", () => {
  it("starts at the first line that says something", async () => {
    const r = await run("\n ;\nemail;first_name\nana@example.com;Ana\n\nben@example.com;Ben\n");
    expect(r).toMatchObject({ status: "done", total: 3, added: 2, updated: 0, skipped: 1, skipReasons: { "Empty row": 1 } });
    expect((await by("ana@example.com")).firstName).toBe("Ana");
  });

  it("goes on at the right row after a stop, with empty lines on top", async () => {
    const id = await make("\n\nemail\na@example.com\nb@example.com\nc@example.com\n");
    await db.update(imports).set({ added: 1, skipped: 1 }).where(eq(imports.id, id));
    await runImport(id);
    expect(await row(id)).toMatchObject({ total: 3, added: 2, skipped: 1 });
    expect((await db.select().from(contacts)).map((c) => c.email)).toEqual(["c@example.com"]);
  });

  it("an empty cell does not wipe what another column for the same thing says", async () => {
    const r = await run(
      ["Email,Email Address,first name,given name,last name,surname,phone,mobile,sms_consent,accepts sms", "ana@example.com,,Ana,,Ash,,+353861234567,,yes,", ",ben@example.com,,Ben,,Bay,,+353861234568,,yes", "cy@example.com,,,,,,+353861234569,,no,yes"].join("\n"),
    );
    expect(r).toMatchObject({ added: 3, skipped: 0 });
    expect(await by("ana@example.com")).toMatchObject({ firstName: "Ana", lastName: "Ash", phone: "+353861234567", smsConsentAt: expect.any(Date) });
    expect(await by("ben@example.com")).toMatchObject({ firstName: "Ben", lastName: "Bay", phone: "+353861234568", smsConsentAt: expect.any(Date) });
    // A no in either column is a no.
    expect((await by("cy@example.com")).smsConsentAt).toBeNull();
  });
});

describe("where imported people came from", () => {
  it("names the file on new contacts only, and keeps who confirmed their consent and when", async () => {
    await upsertContact({ email: "here@example.com", source: "Form: Popup" });
    const at = new Date("2026-12-01T10:00:00Z");
    const id = await make("email\nhere@example.com\nnew@example.com\n", { startedBy: "ed@example.com", consentAt: at });
    await runImport(id);
    expect((await by("here@example.com")).source).toBe("Form: Popup");
    expect((await by("new@example.com")).source).toBe("import: June fair.csv");
    expect(await row(id)).toMatchObject({ startedBy: "ed@example.com", consentAt: at });
  });
});

describe("the uploaded file", () => {
  const DAY = 86_400_000;
  const old = new Date(Date.now() - 2 * DAY);
  const state = async (id: string, v: Partial<typeof imports.$inferInsert>) => void (await db.update(imports).set(v).where(eq(imports.id, id)));

  it("is deleted at night once an import failed or was abandoned, and kept for one that may still run", async () => {
    await clearQueue();
    const csv = "email\na@example.com\n";
    const [failed, abandoned, neverStarted, recent, live, waiting] = [await make(csv), await make(csv), await make(csv), await make(csv), await make(csv), await make(csv)];
    await state(failed, { status: "failed", error: "The disk was full", heartbeatAt: old, createdAt: old });
    await state(abandoned, { status: "running", heartbeatAt: old, createdAt: old });
    await state(neverStarted, { createdAt: old });
    await state(recent, { status: "failed", error: "Oops", heartbeatAt: new Date(), createdAt: old });
    await state(live, { status: "running", heartbeatAt: new Date(), createdAt: old });
    await state(waiting, { status: "failed", heartbeatAt: old, createdAt: old });
    await enqueue(JOBS.importContacts, { importId: waiting }, { startAfter: 3600 });

    await pruneImports();
    expect(await row(failed)).toMatchObject({ csv: "", status: "failed", error: "The disk was full" });
    expect(await row(abandoned)).toMatchObject({ csv: "", status: "failed", error: "The import did not finish. Upload the file again." });
    expect(await row(neverStarted)).toMatchObject({ csv: "", status: "failed" });
    for (const id of [recent, live, waiting]) expect((await row(id)).csv).toBe(csv);
    // A job that turns up late finds no file and says nothing was imported.
    await runImport(abandoned);
    expect((await row(abandoned)).status).toBe("failed");
  });

  it("stays while the queue will try again, and goes with the last try", async () => {
    await clearQueue();
    vi.spyOn(service, "upsertContact").mockRejectedValue(new Error("The disk was full"));
    const id = await make("email\na@example.com\n");
    const job = await enqueue(JOBS.importContacts, { importId: id });
    await db.execute(sql`update pgboss.job set state = 'active', started_on = now(), retry_count = 2 where id = ${job}::uuid`);
    await expect(runImport(id)).rejects.toThrow("The disk was full");
    expect(await row(id)).toMatchObject({ status: "failed", csv: "email\na@example.com\n" });
    await db.execute(sql`update pgboss.job set retry_count = retry_limit where id = ${job}::uuid`);
    await expect(runImport(id)).rejects.toThrow("The disk was full");
    expect(await row(id)).toMatchObject({ status: "failed", csv: "", error: "The disk was full" });
  });
});

describe("names of extra fields", () => {
  const reads = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.filter((c) => JSON.stringify((c[0] as { queryChunks: unknown }).queryChunks).includes("jsonb_object_keys")).length;

  it("are read once a minute, and again when a new one is saved or an import ends", async () => {
    vi.stubEnv("NODE_ENV", "production");
    await upsertContact({ email: "a@example.com", fields: { city: "Cork" } });
    expect(await listFieldNames()).toEqual(["city"]);
    const spy = vi.spyOn(db, "execute");
    expect(await listFieldNames()).toEqual(["city"]);
    // A value under a known name changes nothing in the list.
    await upsertContact({ email: "b@example.com", fields: { city: "Galway" } });
    expect(await listFieldNames()).toEqual(["city"]);
    expect(reads(spy)).toBe(0);
    const c = await upsertContact({ email: "b@example.com", fields: { plan: "Pro" } });
    expect(await listFieldNames()).toEqual(["city", "plan"]);
    await updateContactDetails(c.contact.id, { fields: { city: "Galway", plan: "Pro", size: "M" } });
    expect(await listFieldNames()).toEqual(["city", "plan", "size"]);
    spy.mockRestore();

    // Written past the app, as another process would: seen a minute later, and at once after an import.
    await db.update(contacts).set({ fields: { colour: "red" } });
    expect(await listFieldNames()).toEqual(["city", "plan", "size"]);
    await run("email\nz@example.com\n");
    expect(await listFieldNames()).toEqual(["colour"]);
    await db.update(contacts).set({ fields: { shape: "round" } });
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
    expect(await listFieldNames()).toEqual(["shape"]);
  });

  it("are kept apart for each workspace, and an export always reads them afresh", async () => {
    vi.stubEnv("NODE_ENV", "production");
    await makeContact({ email: "a@example.com" });
    await db.update(contacts).set({ fields: { mine: "1" } });
    // The same database under its own name stands in for a second workspace: what counts is the key.
    const name = new URL(process.env.DATABASE_URL!).pathname.slice(1);
    const second = { ...defaultWorkspace(), database: name };
    expect(await listFieldNames()).toEqual(["mine"]);
    await db.update(contacts).set({ fields: { theirs: "1" } });
    expect(await runInWorkspace(second, () => listFieldNames())).toEqual(["theirs"]);
    expect(await listFieldNames()).toEqual(["mine"]);
    let csv = "";
    for await (const part of exportContacts(null)) csv += part;
    expect(csv.split("\r\n")[0]).toContain(",theirs");
  });

  it("are never remembered between tests", async () => {
    await upsertContact({ email: "a@example.com", fields: { one: "1" } });
    expect(await listFieldNames()).toEqual(["one"]);
    await db.update(contacts).set({ fields: { two: "2" } });
    expect(await listFieldNames()).toEqual(["two"]);
  });
});

describe("the Audience list", () => {
  it("reads the newest contacts from the index", async () => {
    for (let i = 0; i < 5; i++) await makeContact({ email: `p${i}@example.com` });
    const asked: { sql: string; params: unknown[] }[] = [];
    const real = db.select.bind(db);
    vi.spyOn(db, "select").mockImplementation(((...a: []) => {
      const q = real(...a) as unknown as { from: (t: unknown) => unknown };
      const from = q.from.bind(q);
      q.from = (t) => {
        const built = from(t) as { toSQL: () => { sql: string; params: unknown[] }; then: (...x: unknown[]) => unknown };
        const then = built.then.bind(built);
        built.then = (...x) => (asked.push(built.toSQL()), then(...x));
        return built;
      };
      return q;
    }) as never);
    const r = await listContacts({ page: 1, pageSize: 3, total: 5 });
    vi.restoreAllMocks();
    expect(r).toMatchObject({ total: 5 });
    expect(r.rows).toHaveLength(3);
    // The number of contacts was known already, so it is not counted a second time.
    expect(asked.filter((q) => q.sql.includes("count("))).toEqual([]);
    const list = asked.find((q) => q.sql.includes("order by"))!;
    const plan = await db.transaction(async (tx) => {
      await tx.execute(sql`set local enable_seqscan = off`);
      return JSON.stringify((await tx.execute(sql`explain ${sql.raw(list.sql.replace("$1", String(list.params[0])).replace("$2", String(list.params[1] ?? 0)))}`)).rows);
    });
    expect(plan).toContain("contacts_created");
    expect(plan).not.toContain("Sort");
  });

  it("still counts when only some contacts are asked for", async () => {
    await makeContact({ email: "ana@example.com" });
    await makeContact({ email: "ben@example.com" });
    expect((await listContacts({ search: "ana", page: 1, pageSize: 10, total: 2 })).total).toBe(1);
    expect((await listContacts({ page: 1, pageSize: 10 })).total).toBe(2);
  });
});
