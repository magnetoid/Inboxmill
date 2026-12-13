// Product reviews: who can write one, what happens to it, asking for it, the thank-you code, and where it shows.
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { db } from "@/db";
import { approvals, media, orders, reviews, reviewThanks } from "@/db/schema";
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
