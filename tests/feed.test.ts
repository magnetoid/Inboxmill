// Blog posts in emails: reading feeds safely, what is kept when an email is approved or sent, and a draft for each new post.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, links } from "@/db/schema";
import { getText } from "@/lib/net/safe-post";
import { forgetFeeds, parseFeed, readFeed } from "@/lib/email/feed";
import { getPostDrafts, makePostDrafts, savePostDrafts } from "@/lib/email/new-posts";
import { saveTemplate } from "@/lib/email/templates";
import { parseBlocks } from "@/lib/email/blocks";
import { campaignHtml, createCampaign, getCampaign, listCampaigns, resendDraft, updateCampaign } from "@/lib/campaigns/service";
import { cancelCampaign, runCampaign, startCampaign } from "@/lib/campaigns/send";
import { approveRequest, declineRequest, requestSend } from "@/lib/campaigns/approval";
import { preflight } from "@/lib/campaigns/preflight";
import { createKey } from "@/lib/mcp/keys";
import { saveProvider } from "@/lib/providers";
import { createFlow, setFlowStatus, updateFlow } from "@/lib/flows/service";
import { enterFlows } from "@/lib/flows/enter";
import { advanceFlows } from "@/lib/flows/engine";
import { stopBoss } from "@/lib/queue";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { startFake, type FakeReply } from "./helpers/fake-server";
import { startFakeSmtp } from "./helpers/smtp";

beforeAll(() => {
  process.env.WEBHOOK_ALLOW_PRIVATE = "1";
});
afterAll(() => {
  delete process.env.WEBHOOK_ALLOW_PRIVATE;
});

type Item = { title: string; link?: string; body?: string };
const rss = (items: Item[]) => `<?xml version="1.0"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>Tea blog</title><link>https://blog.example</link>
${items.map((i) => `<item><title>${i.title}</title><link>${i.link ?? `https://blog.example/${encodeURIComponent(i.title)}`}</link><guid isPermaLink="false">${i.title}</guid><pubDate>Tue, 01 Dec 2026 10:00:00 GMT</pubDate>${i.body ?? `<description>About ${i.title}</description>`}</item>`).join("\n")}</channel></rss>`;

describe("reading a feed", () => {
  it("RSS: words without tags, the first picture, links only to the web", () => {
    const f = parseFeed(
      rss([
        { title: "Tea &amp;amp; cake &amp;#8217;s day", body: '<description><![CDATA[<p>Come <b>in</b>.<script>alert(1)</script></p><img src="https://blog.example/a.jpg">]]></description>' },
        { title: "Two", body: '<description>Short</description><media:content url="https://blog.example/m.png" medium="image"/><content:encoded><![CDATA[<p>Long text</p>]]></content:encoded>' },
        { title: "Bad", link: "javascript:alert(1)" },
        { title: "Relative", link: "/r", body: `<description>${"word ".repeat(100)}</description>` },
        { title: "Say {{email}}", body: "<description>{{{coupon}}}</description>" },
      ]),
      "https://blog.example/feed/",
    )!;
    expect(f.title).toBe("Tea blog");
    expect(f.posts.map((p) => p.url)).toEqual([expect.stringMatching(/^https:/), "https://blog.example/Two", "https://blog.example/r", expect.stringMatching(/^https:/)]);
    expect(f.posts[0]).toMatchObject({ title: "Tea & cake ’s day", summary: "Come in.", image: "https://blog.example/a.jpg", at: "2026-12-01T10:00:00.000Z" });
    expect(f.posts[1]).toMatchObject({ summary: "Short", image: "https://blog.example/m.png" });
    expect(f.posts[2].summary.length).toBeLessThan(210);
    expect(f.posts[2].summary.endsWith("…")).toBe(true);
    // Words from outside never become personal fields.
    expect(f.posts[3]).toMatchObject({ title: "Say { {email}}", summary: "{ { {coupon}}}" });
  });
  it("Atom, and nothing for a page that is no feed", () => {
    const f = parseFeed(`<feed xmlns="http://www.w3.org/2005/Atom"><title>A</title><entry><title type="html">One</title><id>tag:1</id><link rel="self" href="https://a.example/self"/><link rel="alternate" href="https://a.example/1"/><updated>2026-12-01T10:00:00Z</updated><summary>S</summary></entry></feed>`, "https://a.example")!;
    expect(f.posts).toEqual([{ id: "tag:1", title: "One", url: "https://a.example/1", summary: "S", at: "2026-12-01T10:00:00.000Z" }]);
    expect(parseFeed("<html><body>Hi</body></html>", "https://a.example")).toBeNull();
    expect(parseFeed("not xml", "https://a.example")).toBeNull();
  });
  it("follows redirects, finds the feed of a blog's front page, and stops at big or missing pages", async () => {
    forgetFeeds();
    const s = await startFake((r): FakeReply | undefined => {
      if (r.path === "/old") return { status: 301, headers: { location: "/feed" }, body: "" };
      if (r.path === "/loop") return { status: 302, headers: { location: "/loop" }, body: "" };
      if (r.path === "/feed") return { headers: { "content-type": "application/rss+xml" }, body: rss([{ title: "One" }]) };
      if (r.path === "/blog") return { headers: { "content-type": "text/html" }, body: '<html><head><link rel="alternate" type="application/rss+xml" href="/feed"></head><body>Blog</body></html>' };
      if (r.path === "/big") return { body: "x".repeat(3_000_000) };
      if (r.path === "/page") return { headers: { "content-type": "text/html" }, body: "<html>no feed</html>" };
    });
    expect(await getText(`${s.url}/old`)).toMatchObject({ ok: true, url: `${s.url}/feed` });
    for (const p of ["/loop", "/big", "/none"]) expect((await getText(`${s.url}${p}`)).ok).toBe(false);
    expect(await readFeed(`${s.url}/blog`)).toMatchObject({ ok: true, url: `${s.url}/feed`, title: "Tea blog", posts: [{ title: "One" }] });
    expect((await readFeed(`${s.url}/page`)).ok).toBe(false);
    await s.stop();
  });
  it("never asks an address inside a private network", async () => {
    const was = process.env.WEBHOOK_ALLOW_PRIVATE;
    delete process.env.WEBHOOK_ALLOW_PRIVATE;
    try {
      for (const u of ["http://127.0.0.1/feed", "https://localhost/feed", "http://169.254.169.254/latest", "file:///etc/passwd", "https://[::1]/"]) expect((await getText(u)).ok).toBe(false);
    } finally {
      if (was !== undefined) process.env.WEBHOOK_ALLOW_PRIVATE = was;
    }
  });
});

describe("posts in an email", () => {
  let smtp: Awaited<ReturnType<typeof startFakeSmtp>>;
  let blog: Awaited<ReturnType<typeof startFake>>;
  let items: Item[];
  let down = false;
  beforeEach(async () => {
    await resetDb();
    forgetFeeds();
    items = [{ title: "First", body: '<description>About it</description><enclosure url="https://blog.example/1.jpg" type="image/jpeg"/>' }];
    down = false;
    smtp = await startFakeSmtp();
    blog = await startFake((r) => (r.path === "/feed" ? (down ? { status: 500 } : { body: rss(items) }) : undefined));
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
    await makeContact({ email: "a@example.com" });
  });
  afterEach(async () => {
    await smtp.stop();
    await blog.stop();
  });
  afterAll(stopBoss);
  const block = (more: object = {}) => parseBlocks([{ id: "p", type: "posts", feed: `${blog.url}/feed`, max: 2, label: "Read more", ...more }]);
  const news = async () => updateCampaign((await createCampaign("News")).id, { subject: "News", blocks: block() });
  const htmlNow = async (id: string) => campaignHtml((await getCampaign(id))!);
  const newPost = (title: string) => {
    items = [{ title }, ...items];
    forgetFeeds();
  };
  const run = (id: string) => runCampaign(id, { sleep: async () => {} });

  it("a draft shows the newest, with a picture, words and a button", async () => {
    const c = await news();
    const html = await htmlNow(c.id);
    expect(html).toContain("First");
    expect(html).toContain("About it");
    expect(html).toContain("https://blog.example/1.jpg");
    expect(html).toContain('href="https://blog.example/First"');
    expect(await campaignHtml((await updateCampaign(c.id, { blocks: block({ pictures: false }) })))).not.toContain("1.jpg");
    for (const t of ["Second", "Third"]) newPost(t);
    const later = await htmlNow(c.id);
    expect(later).toContain("Third");
    expect(later).not.toContain("First"); // at most two
  });

  it("what is scheduled or asked for stays as it was seen, until it is a draft again", async () => {
    const c = await news();
    await startCampaign(c.id, { at: new Date(Date.now() + 3600_000) });
    newPost("Second");
    expect(await htmlNow(c.id)).not.toContain("Second");
    await cancelCampaign(c.id);
    expect(await htmlNow(c.id)).toContain("Second");

    const { key } = await createKey({ name: "Agent", access: "prepare" });
    expect((await requestSend(c.id, { keyId: key.id })).ok).toBe(true);
    newPost("Third");
    expect(await htmlNow(c.id)).not.toContain("Third");
    expect((await approveRequest(c.id)).ok).toBe(true);
    await run(c.id);
    expect(smtp.messages[0].html).toContain("Second");
    expect(smtp.messages[0].html).not.toContain("Third");
    expect(smtp.messages[0].html).toContain("/t/c/"); // the links are counted
    // Sent again to people who did not open it: the same posts, not newer ones.
    const again = await resendDraft(c.id);
    expect(await htmlNow(again.id)).toContain("Second");
    expect(await htmlNow(again.id)).not.toContain("Third");
  });

  it("a scheduled email does not take a blog that cannot be read, and stays as it was", async () => {
    const c = await createCampaign("Later");
    await updateCampaign(c.id, { subject: "Hi", blocks: parseBlocks([{ id: "t", type: "text", text: "Hello" }]) });
    expect((await startCampaign(c.id, { at: new Date(Date.now() + 3600_000) })).ok).toBe(true);
    forgetFeeds();
    down = true;
    await expect(updateCampaign(c.id, { blocks: block() })).rejects.toThrow(/blog/);
    const version = { subjectB: "Hey", previewTextB: "", testPercent: 20, waitHours: 4, metric: "opens" as const, blocksB: block() };
    await expect(updateCampaign(c.id, { abTest: version })).rejects.toThrow(/blog/);
    expect((await getCampaign(c.id))!).toMatchObject({ status: "scheduled", abTest: null, blocks: [{ type: "text" }] });
    // Once the blog answers, its posts are kept with the change, those of version B too.
    down = false;
    forgetFeeds();
    await updateCampaign(c.id, { abTest: version });
    expect(Object.values((await getCampaign(c.id))!.posts ?? {}).flat().map((p) => p.title)).toContain("First");
    expect((await updateCampaign(c.id, { blocks: block() })).posts).toBeTruthy();
  });

  it("a blog that does not answer stops the start, and is said before", async () => {
    const c = await news();
    forgetFeeds();
    down = true;
    expect((await preflight(c)).map((f) => f.id)).toContain("feed");
    expect(await startCampaign(c.id)).toMatchObject({ ok: false, error: expect.stringMatching(/blog/) });
    expect((await getCampaign(c.id))!.status).toBe("draft");
    await declineRequest(c.id);
  });

  it("a flow's email shows the newest of the day, counts clicks on it, and goes without it when the blog is down", async () => {
    const f = await createFlow({ name: "Welcome", trigger: { type: "subscribed" } });
    const step = (await updateFlow(f.id, { steps: [{ type: "email" }] })).steps[0];
    if (step.type !== "email") throw new Error("no email");
    await updateCampaign(step.campaignId, { subject: "Hi", blocks: [...parseBlocks([{ id: "t", type: "text", text: "Hello" }]), ...block()] });
    expect(await setFlowStatus(f.id, "live")).toEqual({ ok: true });
    newPost("Fresh");
    const go = async (email: string) => {
      await enterFlows({ type: "subscribed" }, (await makeContact({ email })).id);
      await advanceFlows();
      await run(step.campaignId);
      return smtp.messages.at(-1)!.html!;
    };
    const one = await go("one@example.com");
    expect(one).toContain("Fresh");
    expect((await db.select().from(links).where(eq(links.campaignId, step.campaignId))).map((l) => l.url)).toContain("https://blog.example/Fresh");
    expect(one).not.toContain('href="https://blog.example/Fresh"');
    forgetFeeds();
    down = true;
    const two = await go("two@example.com");
    expect(two).toContain("Hello");
    expect(two).not.toContain("Fresh");
  });

  it("makes a draft for each new post, never one for posts that were there before, and sends nothing", async () => {
    expect(await savePostDrafts({ on: true, feed: `${blog.url}/feed`, templateId: null })).toEqual({ ok: true });
    expect(await getPostDrafts()).toMatchObject({ on: true, feed: `${blog.url}/feed` });
    expect(await makePostDrafts()).toBe(0);
    newPost("Second");
    newPost("Third");
    expect(await makePostDrafts()).toBe(2);
    expect(await makePostDrafts()).toBe(0);
    const made = await listCampaigns();
    expect(made.map((c) => [c.subject, c.status]).sort()).toEqual([["Second", "draft"], ["Third", "draft"]]);
    // Each shows its own post, whatever the blog's newest is.
    const second = made.find((c) => c.subject === "Second")!;
    expect(await campaignHtml(second)).toContain("About Second");
    expect(await campaignHtml(second)).not.toContain("Third");
    expect(second.blocks.some((b) => b.type === "posts")).toBe(false);
    expect(smtp.messages).toHaveLength(0);

    const tpl = await saveTemplate("Post", [...parseBlocks([{ id: "h", type: "heading", text: "From the blog" }]), ...block()], null);
    await savePostDrafts({ on: true, feed: `${blog.url}/feed`, templateId: tpl.id });
    newPost("Fourth");
    expect(await makePostDrafts()).toBe(1);
    const [last] = await db.select().from(campaigns).where(eq(campaigns.subject, "Fourth"));
    expect(await htmlNow(last.id)).toMatch(/From the blog[\s\S]*About Fourth/);

    down = true;
    forgetFeeds();
    expect(await makePostDrafts()).toBe(0); // tried again in an hour
    expect((await savePostDrafts({ on: true, feed: `${blog.url}/other`, templateId: null })).ok).toBe(false);
    down = false;
    await savePostDrafts({ on: false, feed: `${blog.url}/feed`, templateId: null });
    newPost("Fifth");
    expect(await makePostDrafts()).toBe(0);
  });

  it("makes at most five at once, the oldest first, and the rest in the next round", async () => {
    await savePostDrafts({ on: true, feed: `${blog.url}/feed`, templateId: null });
    const many = ["P1", "P2", "P3", "P4", "P5", "P6", "P7"];
    many.forEach((t) => newPost(t));
    expect(await makePostDrafts()).toBe(5);
    expect((await listCampaigns()).map((c) => c.subject).sort()).toEqual(many.slice(0, 5));
    expect(await makePostDrafts()).toBe(2);
    expect((await listCampaigns()).map((c) => c.subject).sort()).toEqual(many);
    expect(await makePostDrafts()).toBe(0);
  });
});
