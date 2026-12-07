import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { settings } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { standInJanus } from "./helpers/janus";
import { getJanusSettings, removeJanus, saveJanusSettings } from "@/lib/janus/settings";
import { askJanus, conversation, newConversation, CUT_OFF, NO_WORDS } from "@/lib/janus/chat";

let janus: Awaited<ReturnType<typeof standInJanus>>;
const KEY = "janus-test-key-for-the-stand-in";

describe("janus chat", () => {
  beforeAll(async () => {
    janus = await standInJanus();
  });
  afterAll(() => janus.close());
  beforeEach(async () => {
    await resetDb();
    janus.script.length = 0;
    janus.requests.length = 0;
  });
  const connect = () => saveJanusSettings({ url: `${janus.url}/`, apiKey: KEY });
  const said = async () => (await conversation()).map((m) => [m.role, m.text, m.error]);

  it("keeps Janus's key encrypted and never hands it back", async () => {
    expect(await getJanusSettings()).toEqual({ url: "", hasKey: false });
    expect(await saveJanusSettings({ url: "not an address", apiKey: KEY })).toMatchObject({ ok: false });
    expect(await saveJanusSettings({ url: "ftp://janus.example.com", apiKey: KEY })).toMatchObject({ ok: false });
    expect(await saveJanusSettings({ url: janus.url, apiKey: " " })).toMatchObject({ ok: false });
    expect(await connect()).toEqual({ ok: true });
    expect(await getJanusSettings()).toEqual({ url: janus.url, hasKey: true });
    const [row] = await db.select().from(settings);
    expect(JSON.stringify(row.value)).not.toContain(KEY);
    // The same address with an empty key keeps the saved key; a new address needs the key again.
    expect(await saveJanusSettings({ url: janus.url, apiKey: "" })).toEqual({ ok: true });
    expect(await saveJanusSettings({ url: "https://janus.example.com", apiKey: "" })).toMatchObject({ ok: false });
    expect(await getJanusSettings()).toEqual({ url: janus.url, hasKey: true });
    await removeJanus();
    expect(await getJanusSettings()).toEqual({ url: "", hasKey: false });
  });

  it("says what to do when Janus is not connected, and calls nobody", async () => {
    const r = await askJanus("How many contacts do I have?");
    expect(r.status).toBe(503);
    expect((await r.json()).error).toMatch(/Settings/);
    expect(janus.requests).toHaveLength(0);
    expect(await conversation()).toEqual([]);
  });

  it("passes the question to Janus, streams the reply back and remembers both", async () => {
    await connect();
    const r = await askJanus("  How many contacts do I have?  ");
    expect(r.status).toBe(200);
    expect(await r.text()).toBe("You have 1 contact.");
    const [req] = janus.requests;
    expect(req.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(req.body.stream).toBe(true);
    expect(req.body.messages[0].role).toBe("system");
    expect(req.body.messages[0].content).toMatch(/Inboxmill/);
    expect(req.body.messages.at(-1)).toEqual({ role: "user", content: "How many contacts do I have?" });
    expect(await said()).toEqual([
      ["you", "How many contacts do I have?", false],
      ["janus", "You have 1 contact.", false],
    ]);
  });

  it("keeps one conversation with Janus until the owner starts a new one", async () => {
    await connect();
    await (await askJanus("One")).text();
    await (await askJanus("Two")).text();
    const [a, b] = janus.requests.map((r) => r.headers["x-janus-session-id"]);
    expect(a).toMatch(/^[A-Za-z0-9-]{8,64}$/);
    expect(b).toBe(a);
    await newConversation();
    expect(await conversation()).toEqual([]);
    await (await askJanus("Three")).text();
    expect(janus.requests[2].headers["x-janus-session-id"]).not.toBe(a);
  });

  it("refuses an empty or oversized message", async () => {
    await connect();
    expect((await askJanus("   ")).status).toBe(400);
    expect((await askJanus("x".repeat(20_001))).status).toBe(400);
    expect(janus.requests).toHaveLength(0);
  });

  it("says so in plain words when Janus cannot be reached, and keeps the question", async () => {
    await saveJanusSettings({ url: "http://127.0.0.1:9", apiKey: KEY });
    const r = await askJanus("Hello");
    expect(r.status).toBe(502);
    expect((await r.json()).error).toMatch(/can't be reached/);
    expect(await said()).toEqual([
      ["you", "Hello", false],
      ["janus", expect.stringMatching(/can't be reached/), true],
    ]);
  });

  it("explains when Janus does not accept the key", async () => {
    await connect();
    janus.script.push({ status: 401, message: "Invalid API key" });
    const r = await askJanus("Hello");
    expect(r.status).toBe(502);
    const { error } = await r.json();
    expect(error).toMatch(/key/i);
    expect(error).not.toContain(KEY);
  });

  it("marks a reply that stopped before Janus finished", async () => {
    await connect();
    janus.script.push({ chunks: ["The first half"], done: false });
    expect(await (await askJanus("Write a lot")).text()).toBe(`The first half${CUT_OFF}`);
    expect((await said())[1]).toEqual(["janus", `The first half${CUT_OFF}`, false]);
  });

  // Seen with a real Janus: after it used a tool, its reply began with two empty lines.
  it("drops empty lines at the start of a reply", async () => {
    await connect();
    janus.script.push({ chunks: ["\n\n", "  \nTwelve people", " are subscribed.\n\nAll good."] });
    expect(await (await askJanus("How many?")).text()).toBe("Twelve people are subscribed.\n\nAll good.");
    expect((await said())[1]).toEqual(["janus", "Twelve people are subscribed.\n\nAll good.", false]);
  });

  // Seen with a real Janus that had no model set up: it ends the reply at once, with no words.
  it("says what to check when Janus finishes without saying anything", async () => {
    await connect();
    janus.script.push({ chunks: [] });
    const text = await (await askJanus("Hello?")).text();
    expect(text).toBe(NO_WORDS);
    expect(text).toMatch(/model/);
    expect((await said())[1]).toEqual(["janus", NO_WORDS, true]);
  });

  it("shows only the latest 200 messages", async () => {
    await connect();
    const { janusMessages } = await import("@/db/schema");
    const first = await askJanus("Start");
    await first.text();
    const [{ sessionId }] = await db.select().from(janusMessages).limit(1);
    await db.insert(janusMessages).values(Array.from({ length: 300 }, (_, i) => ({ sessionId, role: "you" as const, text: `m${i}`, createdAt: new Date(Date.now() + (i + 1) * 1000) })));
    const shown = await conversation();
    expect(shown).toHaveLength(200);
    expect(shown.at(-1)!.text).toBe("m299");
  });
});
