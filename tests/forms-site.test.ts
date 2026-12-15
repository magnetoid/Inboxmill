// A7: who sees a form, games and quizzes, surveys in emails, landing pages and product picks on the shop's site.
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { contacts, productPairs, products, visitors, type FormContent, type FormTrigger } from "@/db/schema";
import { stopBoss } from "@/lib/queue";
import { storeProduct } from "@/lib/shop/sync";
import { zonesOf } from "@/lib/site/countries";
import { createForm, defaultContent, defaultTrigger, getForm, publicForm, setFormStatus, updateForm } from "@/lib/site/forms";
import { identify, recordEvent } from "@/lib/site/events";
import { resetSiteLimits } from "@/lib/site/limit";
import { setCustomerLocale } from "@/lib/i18n/server";
import { FORM_DESIGNS, findDesign } from "@/lib/site/form-designs";
import { addSite } from "@/lib/site/sites";
import { subscribe } from "@/lib/site/subscribe";
import { POST as picks } from "@/app/api/site/picks/route";
import { POST as signUp } from "@/app/api/site/subscribe/route";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { wooProduct } from "./helpers/woo";

const SHOP = "https://shop.example.com/";
afterAll(stopBoss);
const product = async (n: number, more: Record<string, unknown> = {}) => {
  await storeProduct(wooProduct(n, { stock_status: "instock", ...more }));
  return (await db.select().from(products).where(eq(products.externalId, String(n))))[0];
};
const person = async (email: string) => (await db.select().from(contacts).where(eq(contacts.email, email)))[0];
const form = async (content: Partial<FormContent> = {}, kind: "popup" | "bar" | "embedded" = "popup") => {
  const f = await createForm({ name: "Form", kind });
  await updateForm(f.id, { confirm: false, content: { ...defaultContent(), ...content } });
  return f.id;
};

describe("who sees a form", () => {
  beforeEach(resetDb);
  const who = async (w: unknown) => (await updateForm(await form(), { trigger: { ...defaultTrigger(), who: w } })).trigger.who;

  it("keeps what is set and drops what is empty", async () => {
    expect(await who({ visitor: "new", device: "", source: "  ", cartMin: 20, cartMax: null, countries: ["rs", "IE", "rs"] })).toEqual({ visitor: "new", cartMin: 20, countries: ["RS", "IE"] });
    expect(await who({ visitor: "", countries: [] })).toBeUndefined();
    await expect(who({ cartMin: 50, cartMax: 20 })).rejects.toThrow(/below the lowest/);
    await expect(who({ countries: ["XX"] })).rejects.toThrow(/from the list/);
    await expect(who({ visitor: "someone" })).rejects.toThrow();
  });
  it("tells the browser time zones instead of countries, under old and new names", async () => {
    const f = await updateForm(await form(), { trigger: { ...defaultTrigger(), who: { device: "phone", countries: ["RS", "IN"] } } });
    expect(publicForm(f).trigger).toMatchObject({ who: { device: "phone", zones: ["Asia/Calcutta", "Asia/Kolkata", "Europe/Belgrade"] } });
    expect(JSON.stringify(publicForm(f))).not.toContain("countries");
    expect(zonesOf(["US"]).length).toBeGreaterThan(5);
  });
  it("a form from before has no rule and stays as it was", async () => {
    const f = (await getForm(await form()))!;
    expect(publicForm(f).trigger).toEqual(defaultTrigger() satisfies FormTrigger);
  });
});

describe("games and quizzes", () => {
  beforeEach(async () => {
    await resetDb();
    await addSite(SHOP);
  });
  const PRIZES = [{ label: "10% off", code: "TEA10", weight: 1 }, { label: "Nothing", weight: 0 }];
  const quiz = (a: string[] = [], b: string[] = []) => ({
    questions: [
      { key: "taste", text: "What do you like?", options: [{ label: "Fresh", products: a }, { label: "Strong", products: b }] },
      { key: "time", text: "When do you drink it?", options: [{ label: "Morning", products: b }, { label: "Evening" }] },
    ],
  });
  const join = async (formId: string, email: string, more: Partial<Parameters<typeof subscribe>[0]> = {}) => {
    const r = await subscribe({ formId, email, ...more });
    if (!r.ok) throw new Error(r.error);
    return r;
  };
  const live = async (c: Partial<FormContent>) => {
    const id = await form(c);
    expect((await setFormStatus(id, "live")).ok).toBe(true);
    return id;
  };

  it("a scratch card and a gift box draw like the wheel", async () => {
    for (const game of ["scratch", "gift"] as const) {
      const id = await live({ wheel: { game, prizes: PRIZES } });
      const shown = publicForm((await getForm(id))!);
      expect(shown.content.wheel).toEqual({ game, labels: ["10% off", "Nothing"] });
      expect((await join(id, `${game}@example.com`)).prize).toEqual({ index: 0, label: "10% off", code: "TEA10" });
    }
    const old = await form({ wheel: { prizes: PRIZES } });
    expect(publicForm((await getForm(old))!).content.wheel?.game).toBe("wheel");
  });
  it("fits only where there is room, and not both at once", async () => {
    const bar = await form({}, "bar");
    await expect(updateForm(bar, { content: { ...defaultContent(), quiz: quiz() } })).rejects.toThrow(/fit only/);
    await expect(form({ quiz: quiz(), wheel: { prizes: PRIZES } })).rejects.toThrow(/not both/);
    const twice = quiz();
    twice.questions[1].key = "taste";
    await expect(form({ quiz: twice })).rejects.toThrow(/same name/);
  });
  it("a quiz keeps the answers and leads to the products they name most", async () => {
    const [sencha, assam, gone] = [await product(1), await product(2), await product(3, { stock_status: "outofstock" })];
    const id = await live({ quiz: quiz([sencha.id, gone.id], [assam.id, sencha.id]) });
    expect(JSON.stringify(publicForm((await getForm(id))!))).not.toContain(sencha.id);
    const r = await join(id, "a@example.com", { answers: { taste: 1, time: 0 } });
    expect(r.picks!.map((p) => p.name)).toEqual([assam.name, sencha.name]);
    expect((await person("a@example.com")).fields).toMatchObject({ quiz_taste: "Strong", quiz_time: "Morning" });
    // What can no longer be bought is not the answer.
    expect((await join(id, "b@example.com", { answers: { taste: 0 } })).picks!.map((p) => p.name)).toEqual([sencha.name]);
  });
  it("answers that make no sense are left out, and the result is then what the shop sells", async () => {
    const tea = await product(1);
    const id = await live({ quiz: quiz() });
    const r = await join(id, "a@example.com", { answers: { taste: 9, time: "1", __proto__: 0, constructor: 1, other: 0 } });
    expect(r.picks!.map((p) => p.name)).toEqual([tea.name]);
    expect((await person("a@example.com")).fields).toEqual({});
    for (const bad of [null, "x", [1], 5]) expect((await join(id, `${randomUUID()}@example.com`, { answers: bad })).picks).toHaveLength(1);
  });
  it("a stranger who types a customer's address changes nothing and learns nothing", async () => {
    await product(1);
    const id = await live({ quiz: quiz() });
    const known = await makeContact({ email: "known@example.com" });
    const stranger = await join(id, known.email, { answers: { taste: 0 }, visitorId: randomUUID(), url: SHOP });
    const fresh = await join(id, "new@example.com", { answers: { taste: 0 } });
    expect(stranger).toEqual(fresh);
    expect((await person(known.email)).fields).toEqual({});
    const own = randomUUID();
    await db.insert(visitors).values({ id: own, contactId: known.id });
    await join(id, known.email, { answers: { taste: 0 }, visitorId: own });
    expect((await person(known.email)).fields).toEqual({ quiz_taste: "Fresh" });
  });
  it("the endpoint passes the answers on", async () => {
    await product(1);
    const id = await live({ quiz: quiz() });
    const res = await signUp(new Request("http://x/api/site/subscribe", { method: "POST", body: JSON.stringify({ form: id, email: "a@example.com", answers: { time: 1 } }) }));
    expect(res.status).toBe(200);
    expect((await res.json()).picks).toHaveLength(1);
    expect((await person("a@example.com")).fields).toEqual({ quiz_time: "Evening" });
  });
});

describe("product picks on the shop's site", () => {
  const ask = (body: unknown) => picks(new Request("http://x/api/site/picks", { method: "POST", body: JSON.stringify(body) }));
  const names = async (body: Record<string, unknown>) => (((await (await ask({ url: SHOP, ...body })).json()) as { places: { name: string }[][] }).places).map((l) => l.map((p) => p.name));
  let tea: Awaited<ReturnType<typeof product>>, cup: typeof tea, pot: typeof tea, gone: typeof tea;
  const look = (visitorId: string, p: typeof tea) => recordEvent({ visitorId, kind: "product_view", url: p.url!, product: { id: p.externalId, name: p.name, url: p.url } });
  beforeEach(async () => {
    await resetDb();
    resetSiteLimits();
    await addSite(SHOP);
    [tea, cup, pot, gone] = [await product(1), await product(2), await product(3), await product(4, { stock_status: "outofstock" })];
    await db.insert(productPairs).values([{ product: tea.externalId, other: cup.externalId, people: 5 }, { product: tea.externalId, other: gone.externalId, people: 9 }]);
  });

  it("someone unknown sees what goes with the product of the page, never that product or one that is sold out", async () => {
    const [list] = await names({ about: { id: tea.externalId, url: tea.url }, places: [{ source: "for_you", max: 4 }] });
    expect(list[0]).toBe(cup.name);
    expect(list).not.toContain(tea.name);
    expect(list).not.toContain(gone.name);
    expect(await names({ places: [{ source: "viewed", max: 4 }] })).toEqual([[]]);
  });
  it("a browser that agreed sees what it looked at, newest first, and a known contact what is theirs", async () => {
    const v = randomUUID();
    await look(v, tea);
    await look(v, pot);
    expect(await names({ v, about: { id: pot.externalId }, places: [{ source: "viewed", max: 4 }] })).toEqual([[tea.name]]);
    expect((await names({ v, places: [{ source: "for_you", max: 1 }] }))[0]).toEqual([cup.name]);
    // The other browser of the same person.
    const [c, other] = [await makeContact(), randomUUID()];
    await identify(v, c.id);
    await db.insert(visitors).values({ id: other, contactId: c.id });
    expect((await names({ v: other, places: [{ source: "viewed", max: 4 }] }))[0].sort()).toEqual([tea.name, pot.name].sort());
  });
  it("shows a product once on a page, and nothing on a page that is not the owner's", async () => {
    const lists = await names({ places: [{ source: "newest", max: 2 }, { source: "for_you", max: 4 }] });
    expect(new Set(lists.flat()).size).toBe(lists.flat().length);
    expect(lists.flat()).toHaveLength(3);
    expect(await names({ url: "https://elsewhere.example.com/", places: [{ source: "newest", max: 2 }] })).toEqual([[]]);
  });
  it("refuses nonsense", async () => {
    for (const bad of [{}, { url: SHOP, places: [] }, { url: SHOP, places: [{ source: "cart", max: 2 }] }, { url: SHOP, places: [{ source: "newest", max: 99 }] }]) expect((await ask(bad)).status).toBe(400);
    expect(await names({ v: "x' or 1=1", about: "x", places: [{ source: "for_you", max: 1 }] })).toHaveLength(1);
  });
});

describe("ready-made designs", () => {
  beforeEach(resetDb);
  const light = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: string, b: string) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);

  it("each makes a draft that can be saved as it is, and that people can read", async () => {
    for (const d of FORM_DESIGNS) {
      const f = await createForm({ name: d.id, design: d.id });
      expect([f.kind, f.status], d.id).toEqual([d.kind, "draft"]);
      const saved = await updateForm(f.id, { content: f.content, trigger: f.trigger });
      expect(saved.content, d.id).toEqual(f.content);
      expect(saved.trigger, d.id).toEqual(f.trigger);
      expect(contrast(f.content.ink, f.content.background), `${d.id}: words`).toBeGreaterThanOrEqual(4.5);
      expect(contrast("#ffffff", f.content.accent), `${d.id}: button`).toBeGreaterThanOrEqual(4.5);
      // A prize or a discount nobody set up yet must not carry a made-up code.
      expect(f.content.wheel?.prizes.every((p) => !p.code) ?? true).toBe(true);
    }
    expect(new Set(FORM_DESIGNS.map((d) => d.id)).size).toBe(FORM_DESIGNS.length);
  });
  it("speak the customers' language", async () => {
    await setCustomerLocale("de");
    const f = await createForm({ name: "Quiz", design: "quiz" });
    expect(f.content.quiz!.questions[0].text).not.toBe(findDesign("quiz")!.content.quiz!.questions[0].text);
    expect(f.content.button).toBe("Anmelden");
  });
  it("needs a design that exists, or a kind", async () => {
    await expect(createForm({ name: "x", design: "nope" })).rejects.toThrow(/design/);
    await expect(createForm({ name: "x" })).rejects.toThrow();
  });
});

describe("the thank-you words and “Confirm by email”", () => {
  beforeEach(resetDb);
  const said = async (id: string) => (await getForm(id))!.content.success;

  it("do not send people to their inbox when no email comes", async () => {
    const f = await createForm({ name: "Letter", kind: "popup" });
    expect(f.content.success).toBe("Thank you. Check your inbox to confirm.");
    await updateForm(f.id, { confirm: false });
    expect(await said(f.id)).toBe("Thank you. You are on the list.");
    await updateForm(f.id, { confirm: true });
    expect(await said(f.id)).toBe("Thank you. Check your inbox to confirm.");
    const stock = await createForm({ name: "Back", kind: "stock" });
    await updateForm(stock.id, { confirm: false });
    expect(await said(stock.id)).toBe("Thank you. We will write when it is back.");
  });

  it("change in the language they were written in, in both versions of a test", async () => {
    await setCustomerLocale("sr");
    const f = await createForm({ name: "Letter", kind: "popup" });
    await setCustomerLocale("de");
    const after = await updateForm(f.id, { confirm: false, contentB: f.content });
    expect([after.content.success, after.contentB!.success]).toEqual(["Hvala. Na listi ste.", "Hvala. Na listi ste."]);
  });

  it("stay as the owner wrote them", async () => {
    const f = await createForm({ name: "Letter", kind: "popup" });
    await updateForm(f.id, { content: { ...f.content, success: "Lovely to have you." } });
    await updateForm(f.id, { confirm: false });
    expect(await said(f.id)).toBe("Lovely to have you.");
  });
});
