// The advanced blocks of the email editor: saved blocks, codes of one's own, blog posts, which products.
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, couponCodes, orders, products, sends } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { startFakeSmtp } from "./helpers/smtp";
import { parseBlocks, type Block } from "@/lib/email/blocks";
import { sameBlock } from "@/lib/email/tree";
import { changeSavedBlock, createSavedBlock, deleteSavedBlock, listSavedBlocks, renameSavedBlock } from "@/lib/email/saved-blocks";
import { listTemplates, saveTemplate } from "@/lib/email/templates";
import { describePersonal } from "@/lib/email/personal";
import { productFinder } from "@/lib/shop/personal";
import { campaignHtml, createCampaign, getCampaign, updateCampaign } from "@/lib/campaigns/service";
import { stopBoss } from "@/lib/queue";
import { saveProvider } from "@/lib/providers";
import { cancelCampaign, runCampaign, startCampaign } from "@/lib/campaigns/send";
import { connectShop } from "@/lib/shop/connection";
import { startFakeWoo, WOO_KEY, WOO_SECRET } from "./helpers/woo";
import { createFlow, setFlowStatus, updateFlow } from "@/lib/flows/service";
import { advanceFlows } from "@/lib/flows/engine";
import { enterFlows } from "@/lib/flows/enter";
import { readCountdown } from "@/lib/countdown/link";

const text = (id: string, words: string, more: object = {}): Block => parseBlocks([{ id, type: "text", text: words, ...more }])[0];
const wordsOf = (bs: Block[]) => bs.flatMap((b) => (b.type === "columns" ? b.columns.flat() : [b])).map((b) => (b.type === "text" ? b.text : b.type));
afterAll(stopBoss);

describe("saved blocks", () => {
  beforeEach(resetDb);
  const draft = async (blocks: Block[], patch: object = {}) => (await updateCampaign((await createCampaign("News")).id, { blocks, ...patch })).id;
  const blocksOf = async (id: string) => (await getCampaign(id))!.blocks;

  it("are the same whatever their ids, and different when anything else differs", () => {
    expect(sameBlock(text("a", "Hi"), { ...text("b", "Hi"), saved: crypto.randomUUID() })).toBe(true);
    expect(sameBlock(text("a", "Hi"), text("a", "Ho"))).toBe(false);
    expect(sameBlock(text("a", "Hi"), text("a", "Hi", { style: { align: "right" } }))).toBe(false);
    const col = (x: string, w: string): Block => ({ id: x, type: "columns", columns: [[text(`${x}1`, w) as never], []] });
    expect(sameBlock(col("a", "Hi"), col("b", "Hi"))).toBe(true);
    expect(sameBlock(col("a", "Hi"), col("b", "Ho"))).toBe(false);
  });

  it("change in every draft and template that uses them, also inside columns and in version B", async () => {
    const s = await createSavedBlock("Opening hours", text("x", "Open 9 to 5"));
    const copy = (id: string) => ({ ...text(id, "Open 9 to 5"), saved: s.id });
    const one = await draft([text("1", "Hello"), copy("2")]);
    const two = await draft([{ id: "c", type: "columns", columns: [[copy("3") as never], []] }], { subject: "S", abTest: { subjectB: "B", previewTextB: "", testPercent: 20, waitHours: 4, metric: "opens", blocksB: [copy("4")] } });
    await saveTemplate("Letter", [copy("5")], null);
    expect((await listSavedBlocks())[0]).toMatchObject({ name: "Opening hours", emails: 3 });

    const r = await changeSavedBlock(s.id, text("x", "Open 10 to 6"));
    expect(r).toEqual({ ok: true, changed: 3, kept: 0 });
    expect(wordsOf(await blocksOf(one))).toEqual(["Hello", "Open 10 to 6"]);
    expect((await blocksOf(one))[1]).toMatchObject({ id: "2", saved: s.id });
    expect(wordsOf(await blocksOf(two))).toEqual(["Open 10 to 6"]);
    expect(wordsOf((await getCampaign(two))!.abTest!.blocksB as Block[])).toEqual(["Open 10 to 6"]);
    expect(wordsOf((await listTemplates())[0].blocks)).toEqual(["Open 10 to 6"]);
  });

  it("leave alone what someone changed in one email, and every email that is no longer a draft", async () => {
    const s = await createSavedBlock("Hours", text("x", "Open 9 to 5"));
    const own = await draft([{ ...text("1", "Open 9 to 5, closed on Friday"), saved: s.id }]);
    const copy = { ...text("2", "Open 9 to 5"), saved: s.id };
    const frozen: string[] = [];
    for (const status of ["scheduled", "awaiting_approval", "sending", "paused", "sent", "cancelled"] as const) {
      const id = await draft([copy]);
      await db.update(campaigns).set({ status }).where(eq(campaigns.id, id));
      frozen.push(id);
    }
    expect(await changeSavedBlock(s.id, text("x", "Open 10 to 6"))).toEqual({ ok: true, changed: 0, kept: 1 });
    expect(wordsOf(await blocksOf(own))).toEqual(["Open 9 to 5, closed on Friday"]);
    for (const id of frozen) expect(wordsOf(await blocksOf(id))).toEqual(["Open 9 to 5"]);
  });

  it("can be columns, hold no marks of other saved blocks, and can be renamed and deleted", async () => {
    const inner = await createSavedBlock("Inner", text("x", "in"));
    const s = await createSavedBlock("  Two  ", { id: "c", type: "columns", saved: inner.id, columns: [[{ ...text("1", "in"), saved: inner.id } as never], []] });
    expect(s.name).toBe("Two");
    expect(JSON.stringify(s.block)).not.toContain(inner.id);
    await renameSavedBlock(s.id, "Both");
    expect((await listSavedBlocks()).map((x) => x.name)).toEqual(["Both", "Inner"]);
    const id = await draft([{ ...text("2", "in"), saved: inner.id }]);
    await deleteSavedBlock(inner.id);
    expect((await listSavedBlocks()).map((x) => x.name)).toEqual(["Both"]);
    // The email keeps its copy, as a block of its own.
    expect(await blocksOf(id)).toEqual([expect.objectContaining({ id: "2", text: "in" })]);
    expect((await changeSavedBlock(inner.id, text("x", "y"))).ok).toBe(false);
    expect((await changeSavedBlock(s.id, text("x", "now a text"))).ok).toBe(false);
    await expect(createSavedBlock("Bad", { id: "1", type: "button", label: "x", href: "javascript:1" } as never)).rejects.toThrow();
  });
});

describe("a code for each person", () => {
  let smtp: Awaited<ReturnType<typeof startFakeSmtp>>;
  let shop: Awaited<ReturnType<typeof startFakeWoo>>;
  beforeEach(async () => {
    await resetDb();
    smtp = await startFakeSmtp();
    shop = await startFakeWoo();
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
    expect(await connectShop({ url: shop.url, key: WOO_KEY, secret: WOO_SECRET })).toEqual({ ok: true });
    for (const email of ["a@example.com", "b@example.com"]) await makeContact({ email });
  });
  afterEach(async () => {
    await smtp.stop();
    await shop.stop();
  });
  const own = { type: "percent" as const, amount: 10, days: 3, each: true as const };
  const sale = async (patch: object = {}) => updateCampaign((await createCampaign("Sale")).id, { subject: "Sale", coupon: own, blocks: parseBlocks([{ id: "c", type: "coupon", text: "Just for you" }]), ...patch });
  const run = (id: string) => runCampaign(id, { sleep: async () => {} });
  const codesOf = (id: string) => db.select().from(couponCodes).where(eq(couponCodes.campaignId, id));
  const days = (d: Date) => (d.getTime() - Date.now()) / 86_400_000;

  it("is made when their email goes out, is valid from then, and can be used once", async () => {
    const c = await sale();
    expect(await startCampaign(c.id)).toMatchObject({ ok: true });
    expect(shop.state.coupons).toHaveLength(0);
    await run(c.id);
    const codes = await codesOf(c.id);
    expect(codes).toHaveLength(2);
    expect(new Set(codes.map((x) => x.code)).size).toBe(2);
    for (const x of codes) {
      expect(x.madeAt).not.toBeNull();
      expect(days(x.expiresAt)).toBeCloseTo(3, 1);
      expect(shop.state.coupons).toContainEqual(expect.objectContaining({ code: x.code, usage_limit: 1, date_expires_gmt: x.expiresAt.toISOString().slice(0, 19) }));
      const [s] = await db.select().from(sends).where(eq(sends.contactId, x.contactId));
      const mail = smtp.messages.find((y) => y.to.includes(s.email))!;
      expect(mail.html).toContain(x.code);
      expect(mail.html).toContain("Just for you");
      expect(mail.html).toMatch(/Valid until \d+ \w+/);
    }
    expect((await getCampaign(c.id))!.couponCode).toBeNull();
  });

  it("waits while the shop is down, says why, and never makes two for one person", async () => {
    const c = await sale();
    await startCampaign(c.id);
    shop.state.mode = "error";
    await run(c.id);
    expect(smtp.messages).toHaveLength(0);
    const failed = await db.select().from(sends).where(eq(sends.campaignId, c.id));
    expect(failed.map((s) => s.status)).toEqual(["queued", "queued"]);
    expect(failed[0].error).toMatch(/shop/i);
    shop.state.mode = "ok";
    // The shop made one of them after all, and its answer was lost.
    const [first] = await codesOf(c.id);
    shop.state.coupons.push({ id: 99, code: first.code });
    await db.update(sends).set({ nextAttemptAt: new Date(0) }).where(eq(sends.campaignId, c.id));
    await run(c.id);
    expect(smtp.messages).toHaveLength(2);
    expect(shop.state.coupons).toHaveLength(2);
    expect((await codesOf(c.id)).every((x) => x.madeAt)).toBe(true);
  });

  it("works in a flow, for each occasion, with a countdown to its end", async () => {
    const f = await createFlow({ name: "Welcome", trigger: { type: "subscribed" } });
    const step = (await updateFlow(f.id, { steps: [{ type: "email" }] })).steps[0];
    if (step.type !== "email") throw new Error("no email");
    await updateCampaign(step.campaignId, { subject: "Hi", coupon: own, blocks: parseBlocks([{ id: "t", type: "text", text: "{{coupon}} until {{coupon_expires}}" }, { id: "d", type: "countdown", ends: "coupon" }]) });
    expect(await setFlowStatus(f.id, "live")).toEqual({ ok: true });
    expect(shop.state.coupons).toHaveLength(0);
    const p = await makeContact({ email: "new@example.com" });
    await enterFlows({ type: "subscribed" }, p.id);
    await advanceFlows();
    await run(step.campaignId);
    const [x] = await codesOf(step.campaignId);
    expect(days(x.expiresAt)).toBeCloseTo(3, 1);
    expect(smtp.messages[0].html).toContain(`${x.code} until `);
    const token = smtp.messages[0].html!.match(/\/t\/d\/([^"]+)/)![1];
    expect(Math.abs(readCountdown(token)!.at.getTime() - x.expiresAt.getTime())).toBeLessThan(1000);
  });

  it("a shared code says when it ends too; one without an end says nothing of it", async () => {
    const c = await sale({ coupon: { type: "percent", amount: 10, days: 3 }, blocks: parseBlocks([{ id: "c", type: "coupon" }, { id: "d", type: "countdown", ends: "coupon" }]) });
    const at = new Date(Date.now() + 86_400_000);
    expect(await startCampaign(c.id, { at })).toMatchObject({ ok: true });
    expect(days((await getCampaign(c.id))!.couponExpiresAt!)).toBeCloseTo(4, 1);
    await db.update(campaigns).set({ scheduledAt: new Date(0) }).where(eq(campaigns.id, c.id));
    await run(c.id);
    expect(smtp.messages[0].html).toMatch(/Valid until/);
    expect(smtp.messages[0].html).toContain("/t/d/");

    const f = await createFlow({ name: "Welcome", trigger: { type: "subscribed" } });
    const step = (await updateFlow(f.id, { steps: [{ type: "email" }] })).steps[0];
    if (step.type !== "email") throw new Error("no email");
    await updateCampaign(step.campaignId, { subject: "Hi", coupon: { type: "percent", amount: 10, days: 3 }, blocks: parseBlocks([{ id: "c", type: "coupon" }, { id: "d", type: "countdown", ends: "coupon" }]) });
    // A countdown to an end that never comes.
    expect((await setFlowStatus(f.id, "live")).ok).toBe(false);
    await updateCampaign(step.campaignId, { blocks: parseBlocks([{ id: "c", type: "coupon" }]) });
    expect(await setFlowStatus(f.id, "live")).toEqual({ ok: true });
    const p = await makeContact({ email: "new@example.com" });
    await enterFlows({ type: "subscribed" }, p.id);
    await advanceFlows();
    smtp.messages.length = 0;
    await run(step.campaignId);
    expect(smtp.messages).toHaveLength(1);
    expect(smtp.messages[0].html).not.toContain("Valid until");
  });

  it("cannot start without a code to show or a shop to make it, and cannot lose its code while scheduled", async () => {
    const bare = await sale({ coupon: null });
    expect((await startCampaign(bare.id)).ok).toBe(false);
    const c = await sale();
    expect((await startCampaign(c.id, { at: new Date(Date.now() + 3600_000) })).ok).toBe(true);
    await updateCampaign(c.id, { subject: "Sale!" });
    await expect(updateCampaign(c.id, { coupon: null })).rejects.toThrow();
    await expect(updateCampaign(c.id, { coupon: { type: "percent", amount: 10, days: 3 } })).rejects.toThrow();
    await cancelCampaign(c.id);
    await updateCampaign(c.id, { coupon: null });
  });
});

describe("which products a block may show", () => {
  beforeEach(resetDb);
  const names = (l: { name: string }[]) => l.map((p) => p.name).sort();
  it("by category, price and sale, for every source that picks, and in previews", async () => {
    const add = (externalId: string, name: string, priceCents: number | null, categories: string[] | null, more: object = {}) => db.insert(products).values({ externalId, name, priceCents, categories, url: `https://shop.example/${externalId}`, inStock: true, ...more });
    await add("1", "Green tea", 500, ["Tea"]);
    await add("2", "Black tea", 1500, ["Tea", "Gifts"], { priceBeforeCents: 2000, priceDroppedAt: new Date() });
    await add("3", "Teapot", 4000, ["Pots", "Gifts"]);
    await add("4", "Sold-out tea", 900, ["Tea"], { inStock: false });
    await add("5", "Mystery", null, null);
    const who = { contactId: (await makeContact({ email: "a@example.com" })).id, entryKey: "" };
    await db.insert(orders).values({ externalId: "o1", number: "1", email: "z@example.com", status: "completed", totalCents: 1, currency: "EUR", placedAt: new Date(), items: [{ productId: "3", name: "Teapot", quantity: 9, totalCents: 1 }, { productId: "1", name: "Green tea", quantity: 1, totalCents: 1 }] });
    const finder = productFinder();
    const find = async (only: object, source: "newest" | "best_sellers" | "for_you" = "newest") => names(await finder.find(source, who, 9, new Set(), only));
    expect(await find({})).toEqual(["Black tea", "Green tea", "Mystery", "Teapot"]);
    expect(await find({ category: "Tea" })).toEqual(["Black tea", "Green tea"]);
    expect(await find({ category: "tea" })).toEqual(["Black tea", "Green tea"]);
    expect(await find({ min: 10, max: 20 })).toEqual(["Black tea"]);
    expect(await find({ max: 5 })).toEqual(["Green tea"]);
    expect(await find({ sale: true })).toEqual(["Black tea"]);
    expect(await find({ category: "Gifts", min: 20 })).toEqual(["Teapot"]);
    expect(await find({ category: "Tea" }, "best_sellers")).toEqual(["Green tea"]);
    expect(await find({ category: "Tea" }, "for_you")).toEqual(["Black tea", "Green tea"]);
    expect(names(await finder.sample(9, new Set(), { category: "Pots" }))).toEqual(["Teapot"]);

    const c = await updateCampaign((await createCampaign("Tea")).id, { blocks: parseBlocks([{ id: "p", type: "products", source: "newest", max: 9, only: { category: "Pots" } }]) });
    const html = await campaignHtml(c);
    expect(html).toContain("Teapot");
    expect(html).not.toContain("Green tea");
    expect(describePersonal(c.blocks).join()).toMatch(/Pots/);
  });
  it("refuses what makes no sense", () => {
    const block = (only: object) => () => parseBlocks([{ id: "p", type: "products", source: "newest", only }]);
    for (const bad of [{ min: -1 }, { min: 10, max: 5 }, { colour: "red" }]) expect(block(bad)).toThrow();
    expect(block({ category: "", min: 5 })()[0]).toMatchObject({ only: { min: 5 } });
  });
});
