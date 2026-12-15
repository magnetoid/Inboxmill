// Product reviews: who can write one, what happens to it, asking for it, the thank-you code, and where it shows.
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { db } from "@/db";
import { approvals, contacts, links, media, orders, products, reviews, reviewThanks, sends, shops } from "@/db/schema";
import { signToken } from "@/lib/crypto";
import { deleteContact } from "@/lib/contacts/service";
import { listMedia } from "@/lib/media/service";
import { fileSize } from "@/lib/media/storage";
import { createKey, revokeKey } from "@/lib/mcp/keys";
import { fingerprint } from "@/lib/approvals";
import { stopBoss } from "@/lib/queue";
import { readReviewLink, reviewUrl } from "@/lib/reviews/link";
import { answer, approveReviewReply, decide, declineReviewReply, deleteReview, getReview, listReviews, replySnapshot, requestReviewReply, reviewable, reviewStats, writeReview } from "@/lib/reviews/service";
import { getReviewSettings, saveReviewSettings } from "@/lib/reviews/settings";
import { thankFor } from "@/lib/reviews/thanks";
import { connectShop, disconnectShop } from "@/lib/shop/connection";
import { storeOrder, storeProduct } from "@/lib/shop/sync";
import { POST } from "@/app/api/reviews/[token]/route";
import { resetSiteLimits } from "@/lib/site/limit";
import { startFakeSmtp } from "./helpers/smtp";
import { GET as siteGet } from "@/app/api/site/reviews/route";
import type { SiteReviews } from "@/lib/reviews/site";
import { filterToSql } from "@/lib/contacts/filter";
import { parseFilter } from "@/lib/contacts/filter-schema";
import { describeFilter } from "@/lib/contacts/filter-types";
import { resetRateLimit } from "@/lib/mcp/rate-limit";
import { call, connect } from "./helpers/mcp";
import { htmlToText } from "@/lib/email/render";
import { parseBlocks } from "@/lib/email/blocks";
import { campaignHtml, createCampaign, getCampaign, updateCampaign, type Campaign } from "@/lib/campaigns/service";
import { runCampaign } from "@/lib/campaigns/send";
import { createFlow, setFlowStatus, updateFlow } from "@/lib/flows/service";
import { advanceFlows } from "@/lib/flows/engine";
import { makeReadyFlow } from "@/lib/flows/library";
import { saveProvider } from "@/lib/providers";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { startFakeWoo, WOO_KEY, WOO_SECRET, wooOrder, wooProduct } from "./helpers/woo";

const owner = { kind: "user" as const, id: "owner" };
const picture = () => sharp({ create: { width: 2400, height: 1200, channels: 3, background: "#336633" } }).jpeg().withExif({ IFD0: { Copyright: "secret place" } }).toBuffer();
afterAll(stopBoss);

let person: Awaited<ReturnType<typeof makeContact>>;
let link: { orderId: string; contactId: string };
const order = async (n: number, email: string, items: number[], status = "completed") => {
  await storeOrder(wooOrder(n, email, { status, line_items: items.map((i) => ({ product_id: i, name: `Tea ${i}`, sku: `tea-${i}`, quantity: 1, total: "12.50" })) }));
  return (await db.select().from(orders).where(eq(orders.externalId, String(n))))[0];
};
async function setUp() {
  await resetDb();
  for (let i = 1; i <= 4; i++) await storeProduct(wooProduct(i, { stock_status: "instock" }));
  person = await makeContact({ email: "ana@example.com", firstName: "Ana", lastName: "petrović" });
  link = { orderId: (await order(1, person.email, [1, 2])).id, contactId: person.id };
}
const written = async () => (await listReviews())[0];

describe("writing a review", () => {
  beforeEach(setUp);

  it("the link names one order and one person, and nothing else opens it", async () => {
    const token = reviewUrl("https://x.example", link.orderId, link.contactId).split("/r/")[1];
    expect(readReviewLink(token)).toEqual(link);
    expect(readReviewLink(`${token}x`)).toBeNull();
    expect(readReviewLink(signToken({ k: "u", s: link.orderId, l: link.contactId }))).toBeNull();
    expect(await reviewable(link.orderId, (await makeContact()).id)).toBeNull();
    expect(await reviewable(link.orderId, link.contactId)).toMatchObject({ name: "Ana P.", items: [{ product: "1", name: "Tea 1", mine: null }, { product: "2" }] });
  });
  it("only for paid orders and products the shop has", async () => {
    const open = await order(2, person.email, [3], "cancelled");
    expect(await reviewable(open.id, person.id)).toBeNull();
    const odd = await order(3, person.email, [3, 99]);
    expect((await reviewable(odd.id, person.id))!.items.map((i) => i.product)).toEqual(["3"]);
    expect((await writeReview(link, { product: "3", rating: 5 })).ok).toBe(false);
    expect((await writeReview(link, { product: "1", rating: 6 })).ok).toBe(false);
    expect((await writeReview(link, { product: "1", rating: 4.5 })).ok).toBe(false);
  });
  it("waits for the owner, is one for each person and product, and waits again when changed", async () => {
    expect(await writeReview(link, { product: "1", rating: 2, title: " Meh ", text: "Too‮ weak {{coupon}}", author: "Ana P." })).toEqual({ ok: true, status: "pending" });
    const r = await written();
    expect(r).toMatchObject({ title: "Meh", text: "Too  weak { {coupon}}", author: "Ana P.", productName: "Tea 1", rating: 2 });
    expect(await decide(r.id, "published", owner)).toEqual({ ok: true });
    expect(await reviewStats({ product: "1", status: "published" })).toEqual({ count: 1, average: 2 });
    await writeReview(link, { product: "1", rating: 5, text: "Better now" });
    expect(await listReviews()).toHaveLength(1);
    expect(await written()).toMatchObject({ status: "pending", rating: 5 });
    // The owner's screen showed the old words.
    expect(await decide(r.id, "published", owner, r.writtenAt)).toMatchObject({ ok: false, error: expect.stringMatching(/changed/) });
    expect((await decide(r.id, "published", owner, (await written()).writtenAt)).ok).toBe(true);
  });
  it("shows at once when the owner says so", async () => {
    await saveReviewSettings({ publish: "now", thanks: null });
    expect(await writeReview(link, { product: "1", rating: 1 })).toEqual({ ok: true, status: "published" });
  });
  it("keeps pictures without where they were taken, out of the library, and drops those taken away", async () => {
    expect(await writeReview(link, { product: "1", rating: 5, photos: [Buffer.from("<svg onload=alert(1)>")] })).toMatchObject({ ok: false });
    expect(await db.$count(media)).toBe(0);
    expect((await writeReview(link, { product: "1", rating: 5, photos: [await picture(), await picture()] })).ok).toBe(true);
    const r = await written();
    expect(r.photos).toHaveLength(2);
    const [kept] = await db.select().from(media).where(eq(media.id, r.photos[0]));
    expect(kept).toMatchObject({ width: 1600, height: 800, mime: "image/jpeg", origin: "review" });
    expect(await listMedia()).toEqual([]);
    expect((await writeReview(link, { product: "1", rating: 5, keep: r.photos, photos: [await picture(), await picture()] })).ok).toBe(false);
    expect(await db.$count(media)).toBe(2);
    await writeReview(link, { product: "1", rating: 5, keep: [r.photos[0], randomUUID()] });
    expect((await written()).photos).toEqual([r.photos[0]]);
    expect(await db.$count(media)).toBe(1);
    await deleteReview(r.id, owner);
    expect(await db.$count(media)).toBe(0);
    expect(await fileSize(kept.storageKey)).toBeNull();
  });
  it("a picture taken away in another window does not come back", async () => {
    await writeReview(link, { product: "1", rating: 5, photos: [await picture(), await picture()] });
    const r = await written();
    let late!: ReturnType<typeof writeReview>;
    await db.transaction(async (tx) => {
      await tx.update(reviews).set({ photos: [r.photos[0]] }).where(eq(reviews.id, r.id));
      late = writeReview(link, { product: "1", rating: 4, keep: r.photos });
      await new Promise((ok) => setTimeout(ok, 1000)); // it has read the review and waits for this change
    });
    expect(await late).toMatchObject({ ok: true });
    expect(await written()).toMatchObject({ rating: 4, photos: [r.photos[0]] });
  });
  it("stays without a name when the person is deleted", async () => {
    await writeReview(link, { product: "1", rating: 5, author: "Ana P." });
    await deleteContact(person.id);
    expect(await written()).toMatchObject({ author: "", contactId: null, rating: 5 });
  });
});

describe("answers", () => {
  beforeEach(setUp);
  it("an agent suggests one, and only what the owner saw is shown", async () => {
    await writeReview(link, { product: "1", rating: 2, text: "Weak" });
    const id = (await written()).id;
    const { key } = await createKey({ name: "Agent", access: "prepare" });
    expect(await requestReviewReply(id, "Use two spoons.", key.id)).toEqual({ ok: true });
    expect((await requestReviewReply(id, "Again", key.id)).ok).toBe(false);
    expect((await approveReviewReply(id, fingerprint("else"), owner)).ok).toBe(false);
    const seen = fingerprint(replySnapshot((await getReview(id))!));
    expect(await approveReviewReply(id, seen, owner)).toEqual({ ok: true });
    expect(await getReview(id)).toMatchObject({ reply: "Use two spoons.", suggestedReply: null });

    await requestReviewReply(id, "Other", key.id);
    expect(await declineReviewReply(id, "No", owner)).toEqual({ ok: true });
    await requestReviewReply(id, "Third", key.id);
    await writeReview(link, { product: "1", rating: 5, text: "Found it: two spoons" });
    expect(await getReview(id)).toMatchObject({ suggestedReply: null, reply: "Use two spoons." });
    expect((await db.select().from(approvals)).map((a) => a.status).sort()).toEqual(["approved", "declined", "declined"]);
    await requestReviewReply(id, "Fourth", key.id);
    await revokeKey(key.id);
    expect((await getReview(id))!.suggestedReply).toBeNull();
    expect((await requestReviewReply(id, "Fifth", key.id)).ok).toBe(false);
  });
  it("the owner writes and takes away one", async () => {
    await writeReview(link, { product: "1", rating: 2 });
    const id = (await written()).id;
    expect((await answer(id, "x".repeat(2001), owner)).ok).toBe(false);
    expect((await answer(id, "Thank you", owner)).ok).toBe(true);
    expect((await getReview(id))!.reply).toBe("Thank you");
    await answer(id, " ", owner);
    expect(await getReview(id)).toMatchObject({ reply: null, repliedAt: null });
  });
});

describe("the thank-you code", () => {
  let shop: Awaited<ReturnType<typeof startFakeWoo>>;
  beforeEach(async () => {
    await setUp();
    shop = await startFakeWoo();
  });
  afterEach(() => shop.stop());
  const thanks = { type: "percent" as const, amount: 10, days: 30 };

  it("is one for each order, made after the first review, whatever the stars", async () => {
    expect((await saveReviewSettings({ publish: "wait", thanks })).ok).toBe(false); // no shop to make it
    await connectShop({ url: shop.url, key: WOO_KEY, secret: WOO_SECRET });
    // Connecting another shop forgets what the old one gave us.
    await setUpAgain();
    expect(await saveReviewSettings({ publish: "wait", thanks })).toEqual({ ok: true });
    expect((await saveReviewSettings({ publish: "wait", thanks: { ...thanks, amount: 101 } })).ok).toBe(false);
    expect(await thankFor(link.orderId)).toBeNull(); // nothing written yet
    await writeReview(link, { product: "1", rating: 1 });
    shop.state.mode = "error";
    expect(await thankFor(link.orderId)).toBeNull();
    shop.state.mode = "ok";
    const first = await thankFor(link.orderId);
    expect(first!.code).toMatch(/^THAN-/);
    await writeReview(link, { product: "2", rating: 5 });
    expect((await thankFor(link.orderId))!.code).toBe(first!.code);
    expect(shop.state.coupons).toHaveLength(1);
    expect(shop.state.coupons[0]).toMatchObject({ usage_limit: 1 });
    expect(await db.$count(reviewThanks)).toBe(1);
    expect(await getReviewSettings()).toEqual({ publish: "wait", thanks });
  });
  it("is one for an order when two reviews come at the same moment", async () => {
    await connectShop({ url: shop.url, key: WOO_KEY, secret: WOO_SECRET });
    await setUpAgain();
    await saveReviewSettings({ publish: "wait", thanks });
    await writeReview(link, { product: "1", rating: 5 });
    const got = await Promise.all([thankFor(link.orderId), thankFor(link.orderId), thankFor(link.orderId)]);
    expect(new Set(got.map((g) => g?.code)).size).toBe(1);
    expect(got[0]!.code).toBe((await thankFor(link.orderId))!.code);
    expect(shop.state.coupons).toHaveLength(1);
  });
  async function setUpAgain() {
    for (let i = 1; i <= 2; i++) await storeProduct(wooProduct(i, { stock_status: "instock" }));
    link = { orderId: (await order(1, person.email, [1, 2])).id, contactId: person.id };
  }
  it("reviews of another shop's products belong to none of the new ones", async () => {
    await connectShop({ url: shop.url, key: WOO_KEY, secret: WOO_SECRET });
    await setUpAgain();
    await writeReview(link, { product: "1", rating: 4 });
    await disconnectShop();
    const other = await startFakeWoo();
    await connectShop({ url: other.url, key: WOO_KEY, secret: WOO_SECRET });
    await other.stop();
    expect(await listReviews({ product: "1" })).toEqual([]);
    expect(await db.select().from(reviews)).toMatchObject([{ productName: "Tea 1", orderId: null }]);
  });
});

describe("the page in someone's email", () => {
  beforeEach(async () => {
    await setUp();
    resetSiteLimits();
  });
  const token = () => reviewUrl("", link.orderId, link.contactId).split("/r/")[1];
  async function post(t: string, fields: Record<string, string | Blob>, headers: Record<string, string> = {}) {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    // As a browser does it: whole, with its length.
    const made = new Response(form);
    const body = Buffer.from(await made.arrayBuffer());
    const req = new Request("http://x.test/api/reviews/t", { method: "POST", body, headers: { "content-type": made.headers.get("content-type")!, "content-length": String(body.length), ...headers } });
    const r = await POST(req, { params: Promise.resolve({ token: t }) });
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  }
  it("takes a review with a picture, and nothing without the right address", async () => {
    expect((await post("nonsense", { product: "1", rating: "5" })).status).toBe(404);
    expect((await post(token(), { product: "3", rating: "5" })).status).toBe(400);
    expect((await post(token(), { product: "1", rating: "" })).status).toBe(400);
    const r = await post(token(), { product: "1", rating: "4", text: "Good", author: "Ana", photo: new File([new Uint8Array(await picture())], "a.jpg", { type: "image/jpeg" }) });
    expect(r).toEqual({ status: 200, body: { ok: true, status: "pending", thanks: null } });
    expect(await written()).toMatchObject({ rating: 4, author: "Ana", photos: [expect.any(String)] });
  });
  it("is not read when it is too large or does not say how large it is", async () => {
    expect((await post(token(), { product: "1", rating: "5" }, { "content-length": "99999999" })).status).toBe(413);
    expect((await post(token(), { product: "1", rating: "5" }, { "content-length": "" })).status).not.toBe(500);
  });
  it("stops after ten in a minute from one address", async () => {
    for (let i = 0; i < 10; i++) expect((await post(token(), { product: "1", rating: "5" })).status).toBe(200);
    expect((await post(token(), { product: "1", rating: "5" })).status).toBe(429);
  });
});

describe("asking for a review", () => {
  let smtp: Awaited<ReturnType<typeof startFakeSmtp>>;
  beforeEach(async () => {
    await setUp();
    smtp = await startFakeSmtp();
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
  });
  afterEach(() => smtp.stop());
  const ask = [{ id: "t", type: "text", text: "Hi" }, { id: "a", type: "ask_review" }, { id: "b", type: "button", label: "Write it", href: "{{review_url}}" }];
  const shipped = async (n: number, items: number[]) => {
    const at = new Date(Date.now() - 3600_000).toISOString().slice(0, 19);
    await storeOrder(wooOrder(n, person.email, { status: "completed", date_created_gmt: at, date_modified_gmt: at, line_items: items.map((i) => ({ product_id: i, name: `Tea ${i}`, sku: `tea-${i}`, quantity: 1, total: "12.50" })) }));
    return (await db.select().from(orders).where(eq(orders.externalId, String(n))))[0];
  };
  async function flow(blocks: object[]) {
    const f = await createFlow({ name: "Ask", trigger: { type: "order_shipped" } });
    const made = await updateFlow(f.id, { steps: [{ type: "email" }] });
    const step = made.steps[0] as { campaignId: string };
    await updateCampaign(step.campaignId, { subject: "How is it?", blocks: parseBlocks(blocks) });
    expect(await setFlowStatus(f.id, "live")).toEqual({ ok: true });
    return step.campaignId;
  }
  const go = async (campaignId: string) => {
    await advanceFlows();
    await runCampaign(campaignId, { sleep: async () => {} });
  };

  it("shows what they have not reviewed yet, with stars that lead to their own page and are not counted as clicks", async () => {
    const id = await flow(ask);
    await writeReview(link, { product: "1", rating: 5 });
    const o = await shipped(7, [1, 3]);
    await go(id);
    expect(smtp.messages).toHaveLength(1);
    const { html } = smtp.messages[0];
    expect(html).toContain("Tea 3");
    expect(html).not.toContain("Tea 1");
    const page = reviewUrl(process.env.APP_URL!, o.id, person.id);
    for (const n of [1, 2, 3, 4, 5]) expect(html).toContain(`${page}?p=3&amp;stars=${n}`);
    expect(html).toContain(`href="${page}"`);
    expect(html).not.toContain("{{");
    // Five long addresses in a row help nobody who reads plain text.
    const text = htmlToText(html);
    expect(text).not.toContain("stars=");
    expect(text).toContain(`${page}?p=3`);
    expect((await db.select().from(links)).filter((l) => l.url.includes("/r/"))).toEqual([]);
  });
  it("is not sent when there is nothing left to review", async () => {
    const id = await flow(ask);
    await writeReview(link, { product: "1", rating: 5 });
    await shipped(7, [1]);
    await go(id);
    expect(await db.select().from(sends).where(eq(sends.campaignId, id))).toMatchObject([{ status: "skipped", error: expect.stringMatching(/nothing/i) }]);
    expect(smtp.messages).toHaveLength(0);
  });
  it("has no place in news of an order, which also goes to people who never agreed to advertising", async () => {
    const f = await createFlow({ name: "Sent", trigger: { type: "order_shipped" } });
    const made = await updateFlow(f.id, { steps: [{ type: "email" }], transactional: true });
    const id = (made.steps[0] as { campaignId: string }).campaignId;
    await updateCampaign(id, { subject: "Sent", blocks: parseBlocks(ask) });
    expect(await setFlowStatus(f.id, "live")).toMatchObject({ ok: false, error: expect.stringMatching(/review/) });
    await updateCampaign(id, { subject: "Sent", blocks: parseBlocks([ask[0]]) });
    await updateFlow(f.id, { steps: [...made.steps, { type: "sms", text: "How was it? {{review_url}}" }] as never });
    expect(await setFlowStatus(f.id, "live")).toMatchObject({ ok: false, error: expect.stringMatching(/review/) });
  });
  it("the ready-made flow asks with stars", async () => {
    await db.insert(shops).values({ url: "https://shop.example.com", consumerKey: "ck", secret: "x", currency: "EUR" });
    const f = await makeReadyFlow("review");
    const step = f.steps.find((s) => s.type === "email") as { campaignId: string };
    expect((await getCampaign(step.campaignId))!.blocks.map((b) => b.type)).toContain("ask_review");
    const html = await campaignHtml((await getCampaign(step.campaignId))!);
    expect(html).toContain("stars=5");
  });
});

describe("reviews in an email", () => {
  beforeEach(setUp);
  const inEmail = async (ids: string[]) => campaignHtml((await updateCampaign((await createCampaign("News")).id, { blocks: parseBlocks([{ id: "r", type: "reviews", reviews: ids }]) })) as Campaign);
  it("shows the chosen ones as they are now, and only while they are published", async () => {
    await writeReview(link, { product: "1", rating: 4, title: "Lovely <b>", text: "Every morning", author: "Ana P." });
    const r = await written();
    expect(await inEmail([r.id])).not.toContain("Every morning");
    await decide(r.id, "published", owner);
    const html = await inEmail([r.id]);
    expect(html).toContain("Every morning");
    expect(html).toContain("Lovely &lt;b&gt;");
    expect(html).toContain("★★★★☆");
    expect(html).toContain("Ana P.");
    expect(html).toContain("Tea 1");
    // Changed words wait again, so they are not in any email.
    await writeReview(link, { product: "1", rating: 1, text: "No longer" });
    const after = await inEmail([r.id]);
    expect(after).not.toContain("No longer");
    expect(after).not.toContain("Every morning");
  });
});

describe("reviews on the shop's site", () => {
  beforeEach(async () => {
    await setUp();
    resetSiteLimits();
  });
  const ask = async (q: string) => {
    const r = await siteGet(new Request(`http://x.test/api/site/reviews?${q}`));
    return { status: r.status, cors: r.headers.get("access-control-allow-origin"), body: (await r.json()) as SiteReviews };
  };
  it("gives the published ones of the product a page names, and nothing that could tell who wrote them", async () => {
    await writeReview(link, { product: "1", rating: 4, title: "Good", text: "Every morning", author: "Ana P." });
    expect((await ask("id=1")).body).toEqual({ count: 0 });
    const r = await written();
    await decide(r.id, "published", owner);
    await answer(r.id, "Thank you", owner);
    const got = await ask("id=1");
    expect(got).toMatchObject({ status: 200, cors: "*", body: { count: 1, average: 4, words: { average: "4.0", count: "1 review" }, more: false, reviews: [{ rating: 4, title: "Good", author: "Ana P.", reply: "Thank you" }] } });
    expect(JSON.stringify(got.body)).not.toContain(person.id);
    expect(JSON.stringify(got.body)).not.toContain("ana@");
    const [p] = await db.select().from(products).where(eq(products.externalId, "1"));
    expect((await ask(`url=${encodeURIComponent(`${p.url}?utm=1`)}`)).body.count).toBe(1);
    expect((await ask("id=2")).body).toEqual({ count: 0 });
    expect((await ask("")).body).toEqual({ count: 0 });
  });
  it("comes ten at a time", async () => {
    await db.insert(reviews).values(Array.from({ length: 12 }, (_, i) => ({ product: "1", productName: "Tea 1", rating: (i % 5) + 1, status: "published", writtenAt: new Date(Date.now() - i * 1000) })));
    const one = (await ask("id=1")).body;
    expect([one.count, one.reviews.length, one.more, one.reviews[0].author]).toEqual([12, 10, true, "A customer"]);
    const two = (await ask("id=1&page=2")).body;
    expect([two.reviews.length, two.more]).toEqual([2, false]);
  });
});

describe("filters", () => {
  beforeEach(setUp);
  it("find people by what they wrote", async () => {
    const other = await makeContact({ email: "ben@example.com" });
    await writeReview(link, { product: "1", rating: 2 });
    const who = async (c: object) => (await db.select({ id: contacts.id }).from(contacts).where(await filterToSql(parseFilter({ version: 1, match: "all", conditions: [{ type: "did", what: "review", ...c }] })))).map((r) => r.id);
    expect(await who({ op: "at_least", count: 1 })).toEqual([person.id]);
    expect(await who({ op: "exactly", count: 0 })).toEqual([other.id]);
    expect(await who({ op: "at_least", count: 1, where: [{ property: "rating", op: "at_most", value: "3" }] })).toEqual([person.id]);
    expect(await who({ op: "at_least", count: 1, where: [{ property: "rating", op: "at_least", value: "4" }] })).toEqual([]);
    expect(await who({ op: "at_least", count: 1, where: [{ property: "product", op: "is", value: "tea 1" }] })).toEqual([person.id]);
    expect(() => parseFilter({ version: 1, match: "all", conditions: [{ type: "did", what: "review", op: "at_least", count: 1, where: [{ property: "city", op: "is", value: "x" }] }] })).toThrow();
    expect(describeFilter(parseFilter({ version: 1, match: "all", conditions: [{ type: "did", what: "review", op: "at_least", count: 1, where: [{ property: "rating", op: "at_most", value: "3" }] }] }))).toMatch(/: wrote a review: at least 1 time, where stars is at most 3$/);
  });
});

describe("agents", () => {
  beforeEach(async () => {
    await setUp();
    resetRateLimit();
  });
  it("read reviews, suggest answers and put published ones in an email, and cannot publish", async () => {
    await writeReview(link, { product: "1", rating: 5, text: "Lovely" });
    const r = await written();
    const c = await connect((await createKey({ name: "Agent", access: "prepare" })).secret);
    try {
      expect((await call(c, "list_reviews", { status: "pending" })).data).toMatchObject({ count: 1, average_stars: 5, reviews: [{ id: r.id, stars: 5, text: "Lovely", product_id: "1" }] });
      expect((await call(c, "request_review_reply", { review_id: r.id, text: "Thank you" })).data).toMatchObject({ status: "awaiting_approval" });
      expect(await getReview(r.id)).toMatchObject({ reply: null, suggestedReply: "Thank you", status: "pending" });
      const id = (await call(c, "create_campaign", { name: "x" })).data.id;
      const blocks = [{ type: "ask_review" }, { type: "reviews", reviews: [r.id], items: [{ rating: 5, text: "Made up" }] }];
      expect((await call(c, "update_campaign", { id, blocks })).ok).toBe(false);
      await decide(r.id, "published", owner);
      expect((await call(c, "update_campaign", { id, blocks })).ok).toBe(true);
      const html = (await call(c, "preview_campaign", { id })).data.html;
      expect(html).toContain("Lovely");
      expect(html).not.toContain("Made up");
      const names = (await c.listTools()).tools.map((t) => t.name).filter((n) => n.includes("review"));
      expect(names.sort()).toEqual(["list_reviews", "preview_campaign", "request_review_reply"]);
    } finally {
      await c.close();
    }
  });
});
