// Subject lines and preview texts suggested by Janus, and the size of an email as Gmail counts it.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { standInJanus } from "./helpers/janus";
import { resetDb } from "./helpers/db";
import { saveJanusSettings } from "@/lib/janus/settings";
import { subjectIdeas } from "@/lib/janus/subjects";
import { createCampaign, getCampaign, updateCampaign } from "@/lib/campaigns/service";
import { preflight } from "@/lib/campaigns/preflight";
import { parseBlocks } from "@/lib/email/blocks";
import { stopBoss } from "@/lib/queue";

let janus: Awaited<ReturnType<typeof standInJanus>>;
beforeAll(async () => void (janus = await standInJanus()));
afterAll(async () => {
  await janus.close();
  await stopBoss();
});
beforeEach(async () => {
  await resetDb();
  janus.script.length = 0;
  janus.requests.length = 0;
});
const draft = async (patch: object = {}) => (await updateCampaign((await createCampaign("Autumn")).id, { subject: "News", blocks: parseBlocks([{ id: "t", type: "text", text: "Our autumn teas are here, {{first_name|there}}." }]), ...patch })).id;
const answer = (list: unknown) => janus.script.push({ chunks: ["Sure:\n```json\n", JSON.stringify(list), "\n```"] });
const five = Array.from({ length: 5 }, (_, i) => ({ subject: `Autumn ${i}`, preview: `Teas ${i}` }));

describe("subject ideas", () => {
  const link = () => saveJanusSettings({ url: janus.url, apiKey: "janus-test-key-for-the-stand-in" });
  it("need Janus, and something written", async () => {
    expect(await subjectIdeas(await draft())).toMatchObject({ ok: false, error: expect.stringMatching(/Settings/) });
    await link();
    expect((await subjectIdeas(await draft({ blocks: [] }))).ok).toBe(false);
    expect((await subjectIdeas(crypto.randomUUID())).ok).toBe(false);
    expect(janus.requests).toHaveLength(0);
  });
  it("come from the words of the email, in the customer's language, and change nothing", async () => {
    await link();
    const id = await draft();
    answer(five);
    expect(await subjectIdeas(id)).toEqual({ ok: true, ideas: five });
    const sent = JSON.stringify(janus.requests[0].body);
    expect(sent).toContain("Our autumn teas are here");
    expect(sent).toContain("English");
    expect((await getCampaign(id))!.subject).toBe("News");
  });
  it("leave out what cannot be used, and ask again when nothing can", async () => {
    await link();
    const id = await draft();
    answer([{ subject: "Hi {{first_name|there}}", preview: "" }, { subject: "{{fields.secret}}", preview: "x" }, { subject: "", preview: "x" }, { subject: "y".repeat(300), preview: "" }, "words", { subject: "Two\nlines", preview: "a\n b" }]);
    expect(await subjectIdeas(id)).toEqual({ ok: true, ideas: [{ subject: "Hi {{first_name|there}}", preview: "" }, { subject: "Two lines", preview: "a b" }] });
    janus.script.push({ chunks: ["I would rather talk about the weather."] });
    answer(five.slice(0, 1));
    expect(await subjectIdeas(id)).toEqual({ ok: true, ideas: five.slice(0, 1) });
    janus.script.push({ chunks: ["no"] }, { chunks: ["no"] });
    expect((await subjectIdeas(id)).ok).toBe(false);
  });
});

describe("the size Gmail counts", () => {
  it("includes the addresses that count clicks", async () => {
    // Short links, which become long ones when the email is sent.
    const many = parseBlocks([{ id: "h", type: "html", html: Array.from({ length: 700 }, (_, i) => `<a href="https://a.example/${i}">${i}</a>`).join(" ") }]);
    const c = await updateCampaign((await createCampaign("Big")).id, { subject: "Big", blocks: many });
    const size = (await preflight(c)).find((f) => f.id === "size");
    expect(size?.n).toBeGreaterThan(102);
    const small = await updateCampaign((await createCampaign("Small")).id, { subject: "Small", blocks: many.map((b) => ({ ...b, html: "<p>Hi</p>" }) as never) });
    expect((await preflight(small)).some((f) => f.id === "size")).toBe(false);
  });
});
