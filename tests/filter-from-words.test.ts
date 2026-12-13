import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { campaigns, flows, janusMessages, products, savedFilters } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { standInJanus } from "./helpers/janus";
import { makeContact } from "./helpers/factory";
import { call, connect } from "./helpers/mcp";
import { saveJanusSettings } from "@/lib/janus/settings";
import { filterFromWords } from "@/lib/janus/filter";
import { createKey } from "@/lib/mcp/keys";
import { resetRateLimit } from "@/lib/mcp/rate-limit";
import { upsertSavedFilter } from "@/lib/contacts/saved-filters";
import { parseFilter, type Condition } from "@/lib/contacts/filter";
import { trackEvent } from "@/lib/events/custom";
import { stopBoss } from "@/lib/queue";

const F = (...conditions: Condition[]) => parseFilter({ version: 1, match: "all", conditions });
const VIP = F({ type: "tag", op: "has", tag: "vip" });
const GONE = "99999999-9999-4999-8999-999999999999";
let janus: Awaited<ReturnType<typeof standInJanus>>;
beforeAll(async () => void (janus = await standInJanus()));
afterAll(async () => {
  await janus.close();
  await stopBoss();
});
beforeEach(async () => {
  await resetDb();
  resetRateLimit();
  janus.script.length = 0;
  janus.requests.length = 0;
  await makeContact({ email: "ana.secret@example.com", firstName: "Ana", tags: ["vip"] });
});

describe("a filter from a sentence", () => {
  const link = () => saveJanusSettings({ url: janus.url, apiKey: "janus-test-key-for-the-stand-in" });

  it("says what to do without Janus, and calls nobody", async () => {
    const r = await filterFromWords("people who bought tea");
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/Settings/) });
    expect(janus.requests).toHaveLength(0);
  });

  it("gives Janus the format and the names in use, never a person, and takes the filter from its answer", async () => {
    await link();
    await db.insert(products).values({ externalId: "7", name: "Teapot", categories: ["Pots"] });
    janus.script.push({ chunks: ["Here it is:\n```json\n", JSON.stringify({ version: 1, match: "all", conditions: [{ type: "tag", op: "has", tag: "vip" }, { type: "bought", op: "has_not", product: "7" }] }), "\n```\nAnything else?"] });
    const r = await filterFromWords("VIPs who never bought the teapot");
    expect(r).toEqual({ ok: true, filter: F({ type: "tag", op: "has", tag: "vip" }, { type: "bought", op: "has_not", product: "7", name: "Teapot" }) });
    const sent = JSON.stringify(janus.requests[0].body);
    expect(sent).toContain("Teapot");
    expect(sent).toContain("Pots");
    expect(sent).toContain("VIPs who never bought the teapot");
    expect(sent).not.toContain("ana.secret");
    // Not part of the owner's chat, and nothing was saved.
    expect(await db.select().from(janusMessages)).toEqual([]);
    expect(await db.select().from(savedFilters)).toEqual([]);
  });

  it("tells Janus once what was wrong, then gives up in plain words", async () => {
    await link();
    const invented = JSON.stringify({ version: 1, match: "all", conditions: [{ type: "segment", op: "in", segment: GONE, name: "VIP" }] });
    janus.script.push({ chunks: [invented] }, { chunks: [JSON.stringify(VIP)] });
    expect(await filterFromWords("VIPs")).toEqual({ ok: true, filter: VIP });
    expect(janus.requests[1].body.messages.at(-1).content).toMatch(/no saved filter/i);
    janus.script.push({ chunks: ["I cannot do that."] }, { chunks: ["No."] });
    const r = await filterFromWords("people born under Mars");
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/Janus/) });
    expect(janus.requests).toHaveLength(4);
  });

  it("a Janus that refuses or is away is said in plain words", async () => {
    await link();
    janus.script.push({ status: 401 });
    expect(await filterFromWords("VIPs")).toMatchObject({ ok: false, error: expect.stringMatching(/key/) });
    expect(await filterFromWords("   ")).toMatchObject({ ok: false });
    expect(janus.requests).toHaveLength(1);
  });
});

it("an id in capital letters is the same id", async () => {
  const id = await upsertSavedFilter({ name: "VIP", filter: VIP });
  expect(F({ type: "segment", op: "in", segment: id.toUpperCase(), name: "VIP" })).toEqual(F({ type: "segment", op: "in", segment: id, name: "VIP" }));
});

describe("agents and segments", () => {
  const agent = async (access: "read" | "prepare") => connect((await createKey({ name: "A", access })).secret);

  it("list what a filter can name, check one without saving it, and read growth", async () => {
    const id = await upsertSavedFilter({ name: "VIP", filter: VIP });
    await trackEvent({ email: "ana.secret@example.com", name: "Booked a table", properties: { guests: 4 } });
    const c = await agent("read");
    const o = (await call(c, "list_filter_options")).data;
    expect(o).toMatchObject({ tags: ["vip"], saved_filters: [{ id, name: "VIP" }], events: [{ name: "Booked a table", properties: ["guests"] }], categories: [], forms: [], countries: [] });
    const filter = { version: 1, match: "all", conditions: [{ type: "segment", op: "in", segment: id, name: "something else" }] };
    // The name an agent gives is not believed.
    expect((await call(c, "prepare_filter", { filter })).data).toMatchObject({ people: 1, words: 'Subscribed people who match all of: are in the segment "VIP"', filter: F({ type: "segment", op: "in", segment: id, name: "VIP" }) });
    expect((await call(c, "count_filter", { filter })).data).toMatchObject({ people: 1, words: expect.stringContaining('"VIP"') });
    expect(await db.select().from(savedFilters)).toHaveLength(1);
    const bad = await call(c, "prepare_filter", { filter: { version: 1, match: "all", conditions: [{ type: "segment", op: "in", segment: GONE, name: "VIP" }] } });
    expect(bad).toMatchObject({ ok: false, text: expect.stringMatching(/no saved filter/i) });
    expect((await call(c, "filter_growth", { id })).data).toMatchObject({ name: "VIP", sizes: [{ people: 1 }] });
    expect((await call(c, "customer_group_moves", {})).data).toMatchObject({ moves: [] });
  });

  it("cannot change a saved filter that a live flow runs on; a draft is no obstacle", async () => {
    const id = await upsertSavedFilter({ name: "VIP", filter: VIP });
    const c = await agent("prepare");
    const wider = { version: 1, match: "all", conditions: [] };
    await db.insert(flows).values({ name: "Welcome", status: "live", trigger: { type: "subscribe" }, rules: { only: F({ type: "segment", op: "in", segment: id, name: "VIP" }) } });
    const r = await call(c, "save_filter", { id, name: "VIP", filter: wider });
    expect(r).toMatchObject({ ok: false, text: expect.stringContaining("Welcome") });
    expect((await db.select().from(savedFilters))[0].filter).toEqual(VIP);
    // Paused is no different: the owner turns it on again without reading its filters.
    await db.update(flows).set({ status: "paused" });
    expect(await call(c, "save_filter", { id, name: "VIP", filter: wider })).toMatchObject({ ok: false, text: expect.stringContaining("Welcome") });
    // Only its name may change.
    expect((await call(c, "save_filter", { id, name: "Best customers", filter: VIP })).ok).toBe(true);
    await db.delete(flows);
    await db.insert(campaigns).values({ name: "Draft", filter: F({ type: "segment", op: "in", segment: id, name: "VIP" }) });
    expect((await call(c, "save_filter", { id, name: "VIP", filter: wider })).ok).toBe(true);
  });

  it("is told in words when a filter leads back to itself", async () => {
    const id = await upsertSavedFilter({ name: "VIP", filter: VIP });
    const r = await call(await agent("prepare"), "save_filter", { id, name: "VIP", filter: F({ type: "segment", op: "in", segment: id, name: "VIP" }) });
    expect(r).toMatchObject({ ok: false, text: expect.stringMatching(/leads back/) });
  });
});
