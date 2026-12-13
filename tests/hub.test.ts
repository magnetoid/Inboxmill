// The customer page: who gets in and what they may see; and wish lists, on the shop's site and in flows.
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { contacts, hubCodes, products, visitors, wishlistItems } from "@/db/schema";
import { POST as wish } from "@/app/api/site/wishlist/route";
import { signToken } from "@/lib/crypto";
import { deleteContact } from "@/lib/contacts/service";
import { addSuppression } from "@/lib/contacts/suppression";
import { askForCode, deliverCodes, useCode } from "@/lib/hub/codes";
import { accountUrl, hiddenEmail, openLink, readAccountLink, readSession, sessionCookie, signedIn } from "@/lib/hub/session";
import { saveHubSettings } from "@/lib/hub/settings";
import { addWishes, mostWished, wishedIds } from "@/lib/hub/wishlist";
import { saveProvider } from "@/lib/providers";
import { stopBoss } from "@/lib/queue";
import { storeProduct } from "@/lib/shop/sync";
import { identify, identifyByToken, identifyToken } from "@/lib/site/events";
import { resetSiteLimits } from "@/lib/site/limit";
import { addSite } from "@/lib/site/sites";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { startFakeSmtp } from "./helpers/smtp";
import { wooProduct } from "./helpers/woo";

const DAY = 86_400_000;
afterAll(stopBoss);
const product = async (n: number, more: Record<string, unknown> = {}) => {
  await storeProduct(wooProduct(n, { stock_status: "instock", ...more }));
  return (await db.select().from(products).where(eq(products.externalId, String(n))))[0];
};

describe("getting in", () => {
  beforeEach(async () => {
    await resetDb();
    await saveHubSettings({ on: true });
  });

  it("a link from an email names one person, for a week, and is good for nothing else", async () => {
    const c = await makeContact();
    const token = accountUrl("https://x.example", c.id).split("/a/")[1];
    expect(readAccountLink(token)).toBe(c.id);
    expect(readAccountLink(token, Date.now() + 8 * DAY)).toBeNull();
    expect(readAccountLink(`${token}x`)).toBeNull();
    expect(readAccountLink(signToken({ k: "v", s: c.id, l: Date.now().toString(36) }))).toBeNull();
    expect(readSession(token)).toBeNull(); // not a cookie
    expect(readAccountLink(sessionCookie({ contactId: c.id, level: "code" }))).toBeNull();
    expect(await openLink(token, undefined)).toEqual({ contactId: c.id, level: "link" });
  });
  it("someone who signed in with a code stays who they are when they open a link", async () => {
    const [a, b] = [await makeContact(), await makeContact()];
    const mine = sessionCookie({ contactId: a.id, level: "code" });
    for (const who of [a, b]) expect(await openLink(accountUrl("", who.id).split("/a/")[1], mine)).toBeNull();
    expect(await openLink(accountUrl("", b.id).split("/a/")[1], sessionCookie({ contactId: a.id, level: "link" }))).toMatchObject({ contactId: b.id });
  });
  it("the session ends after 30 days, with the contact, and when the owner turns the page off", async () => {
    const c = await makeContact();
    expect(readSession(sessionCookie({ contactId: c.id, level: "code" }, Date.now() - 31 * DAY))).toBeNull();
    expect(readSession(signToken({ k: "h", s: c.id, l: `owner.${Date.now().toString(36)}` }))).toBeNull();
    const cookie = sessionCookie({ contactId: c.id, level: "code" });
    expect(await signedIn(cookie)).toMatchObject({ contactId: c.id, level: "code", email: c.email });
    await saveHubSettings({ on: false });
    expect(await signedIn(cookie)).toBeNull();
    await saveHubSettings({ on: true });
    await deleteContact(c.id);
    expect(await signedIn(cookie)).toBeNull();
  });
  it("hides the middle of an address", () => {
    expect(["anna@example.com", "a@example.com", "ab@example.com"].map(hiddenEmail)).toEqual(["an…@example.com", "…@example.com", "a…@example.com"]);
  });
});

describe("a code by email", () => {
  let smtp: Awaited<ReturnType<typeof startFakeSmtp>>;
  beforeEach(async () => {
    await resetDb();
    await saveHubSettings({ on: true });
    smtp = await startFakeSmtp();
    await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Tea Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
  });
  afterEach(() => smtp.stop());
  const lastCode = () => /^(\d{6}) is your code for Tea Shop$/.exec(smtp.messages.at(-1)!.subject)![1];

  it("opens the page once", async () => {
    const c = await makeContact({ email: "ana@example.com" });
    expect(await askForCode(" Ana@Example.com ")).toEqual({ ok: true });
    expect(await deliverCodes()).toBe(1);
    expect(smtp.messages[0].to).toBe("ana@example.com");
    const code = lastCode();
    expect((await db.select().from(hubCodes))[0].code).not.toContain(code);
    expect(await useCode("ana@example.com", `${code.slice(0, 3)} ${code.slice(3)}`)).toEqual({ ok: true, contactId: c.id });
    expect((await useCode("ana@example.com", code)).ok).toBe(false);
  });
  it("says the same for a stranger, and sends nothing", async () => {
    expect(await askForCode("nobody@example.com")).toEqual({ ok: true });
    expect(await deliverCodes()).toBe(0);
    expect(smtp.messages).toHaveLength(0);
    expect((await askForCode("nonsense")).ok).toBe(false);
  });
  it("goes to someone who unsubscribed, not to an address that does not work", async () => {
    await makeContact({ email: "gone@example.com" });
    await makeContact({ email: "dead@example.com" });
    await db.update(contacts).set({ status: "unsubscribed" }).where(eq(contacts.email, "gone@example.com"));
    await addSuppression("gone@example.com", "unsubscribed");
    await addSuppression("dead@example.com", "bounced");
    await askForCode("gone@example.com");
    await askForCode("dead@example.com");
    await deliverCodes();
    expect(smtp.messages.map((x) => x.to)).toEqual(["gone@example.com"]);
  });
  it("gives five tries, ten minutes, and only to the newest code", async () => {
    const c = await makeContact({ email: "ana@example.com" });
    const ask = async () => {
      await askForCode("ana@example.com");
      await deliverCodes();
      return lastCode();
    };
    const first = await ask();
    const second = await ask();
    if (first !== second) expect((await useCode(c.email, first)).ok).toBe(false);
    const wrong = second === "000000" ? "000001" : "000000";
    const guesses = await Promise.all(Array.from({ length: 12 }, () => useCode(c.email, wrong)));
    expect(guesses.every((g) => !g.ok)).toBe(true);
    expect((await useCode(c.email, second)).ok).toBe(false); // no tries left
    const third = await ask();
    await db.update(hubCodes).set({ sentAt: new Date(Date.now() - 11 * 60_000) });
    expect((await useCode(c.email, third)).ok).toBe(false);
    // Three in a quarter of an hour; the answer does not say so.
    expect(await askForCode(c.email)).toEqual({ ok: true });
    expect(await db.$count(hubCodes)).toBe(3);
  });
  it("sends nothing while the page is off", async () => {
    await makeContact({ email: "ana@example.com" });
    await saveHubSettings({ on: false });
    expect((await askForCode("ana@example.com")).ok).toBe(false);
  });
});

describe("the wish list on the shop's site", () => {
  const call = async (body: object) => {
    const r = await wish(new Request("https://mill.example/api/site/wishlist", { method: "POST", body: JSON.stringify({ url: "https://shop.example/tea", ...body }) }));
    return { status: r.status, body: await r.json() };
  };
  beforeEach(async () => {
    await resetDb();
    resetSiteLimits();
    await saveHubSettings({ on: true });
    await addSite("shop.example");
  });

  it("keeps a browser's list, and says which products the shop sells", async () => {
    const [tea, mug] = [await product(1), await product(2)];
    const v = randomUUID();
    const first = await call({ v, ask: [{ id: "2" }, { id: "99" }, { url: tea.url }], add: [tea.id] });
    expect(first.body).toEqual({ on: true, known: [mug.id, null, tea.id], items: [tea.id] });
    expect((await call({ v, add: [tea.id, mug.id, randomUUID(), "x"] })).body.items).toHaveLength(2);
    expect((await call({ v, remove: [tea.id] })).body.items).toEqual([mug.id]);
  });
  it("keeps nothing without consent, and nothing from other sites or while it is off", async () => {
    const tea = await product(1);
    expect((await call({ ask: [{ id: "1" }], add: [tea.id] })).body).toEqual({ on: true, known: [tea.id], items: null });
    expect((await call({ v: randomUUID(), url: "https://other.example/", add: [tea.id] })).body).toEqual({ on: false });
    await saveHubSettings({ on: false });
    expect((await call({ v: randomUUID(), add: [tea.id] })).body).toEqual({ on: false });
    expect([await db.$count(wishlistItems), await db.$count(visitors)]).toEqual([0, 0]);
    expect((await call({ v: "nonsense", ask: "x", add: 5 })).body).toEqual({ on: false });
  });
  it("becomes the person's when they sign up, and keeps the day a thing was put there", async () => {
    const [tea, mug] = [await product(1), await product(2)];
    const c = await makeContact();
    const v = randomUUID();
    await addWishes({ contactId: c.id }, [tea.id]);
    await call({ v, add: [tea.id, mug.id] });
    await identify(v, c.id);
    expect((await wishedIds({ contactId: c.id })).sort()).toEqual([tea.id, mug.id].sort());
    expect(await db.$count(wishlistItems)).toBe(2);
    expect((await call({ v, remove: [mug.id] })).body.items).toEqual([tea.id]);
  });
  it("a link from an email does not take over what was there before", async () => {
    const tea = await product(1);
    const c = await makeContact();
    const v = randomUUID();
    await call({ v, add: [tea.id] });
    await identifyByToken(v, identifyToken(c.id));
    expect(await wishedIds({ contactId: c.id })).toEqual([]);
  });
  it("counts what people wait for, and goes when the contact goes", async () => {
    const [tea, mug] = [await product(1), await product(2)];
    const [a, b] = [await makeContact(), await makeContact()];
    await addWishes({ contactId: a.id }, [tea.id, mug.id]);
    await addWishes({ contactId: b.id }, [tea.id]);
    await call({ v: randomUUID(), add: [tea.id] });
    expect((await mostWished()).map((p) => [p.productId, p.people, p.contacts])).toEqual([["1", 3, 2], ["2", 1, 1]]);
    await deleteContact(a.id);
    expect((await mostWished()).map((p) => p.people)).toEqual([2]);
  });
});

describe("how many are left", () => {
  beforeEach(resetDb);
  it("is kept from the shop, with when it last changed", async () => {
    expect(await product(1, { stock_quantity: 9 })).toMatchObject({ stock: 9, stockAt: null });
    expect(await product(1, { stock_quantity: 9 })).toMatchObject({ stock: 9, stockAt: null });
    expect((await product(1, { stock_quantity: 3 })).stockAt).not.toBeNull();
    expect(await product(2, { stock_quantity: 3, backorders_allowed: true })).toMatchObject({ stock: null });
    expect(await product(2, { stock_quantity: null })).toMatchObject({ stock: null });
  });
});
