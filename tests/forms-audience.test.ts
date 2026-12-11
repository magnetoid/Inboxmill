// Two-step forms, the prize wheel, A/B tests of forms, and customer groups.
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { contacts, formPrizes, predictions, shops, visitors } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { wooOrder } from "./helpers/woo";
import { signToken } from "@/lib/crypto";
import { addSite } from "@/lib/site/sites";
import { createForm, defaultContent, getForm, publicForm, setFormStatus, updateForm } from "@/lib/site/forms";
import { ahead } from "@/lib/site/form-content";
import { completeSignup, INVALID_PHONE, subscribe } from "@/lib/site/subscribe";
import { formTestStats, recordEvent } from "@/lib/site/events";
import { storeOrder } from "@/lib/shop/sync";
import { computePredictions, getPrediction, groupCounts } from "@/lib/predictions/compute";
import { countRecipients, parseFilter } from "@/lib/contacts/filter";
import { describeFilter } from "@/lib/contacts/filter-types";
import { POST } from "@/app/api/site/subscribe/route";
import { stopBoss } from "@/lib/queue";
import type { FormContent } from "@/db/schema";

const URL_ = "https://shop.example.com/";
const person = async (email: string) => (await db.select().from(contacts).where(eq(contacts.email, email)))[0];
const PRIZES = [{ label: "10% off", code: "TEA10", weight: 1 }, { label: "Nothing", weight: 0 }];

describe("forms and audience", () => {
  beforeEach(async () => {
    await resetDb();
    await addSite(URL_);
  });
  afterAll(stopBoss);

  async function live(content: Partial<FormContent>, contentB?: Partial<FormContent>) {
    const f = await createForm({ name: "Form", kind: "popup" });
    await updateForm(f.id, { confirm: false, content: { ...defaultContent(), ...content }, ...(contentB ? { contentB: { ...defaultContent(), ...contentB } } : {}) });
    expect((await setFormStatus(f.id, "live")).ok).toBe(true);
    return f.id;
  }
  const ok = async (input: Parameters<typeof subscribe>[0]) => {
    const r = await subscribe(input);
    if (!r.ok) throw new Error(r.error);
    return r;
  };

  describe("two steps", () => {
    const STEPS = { askFirstName: true, askPhone: true, phoneNote: "Texts from us.", phoneChannels: ["sms" as const], steps: true };

    it("the second step adds the name and phone of whoever just signed up", async () => {
      const formId = await live(STEPS);
      const { ticket } = await ok({ formId, email: "new@example.com" });
      expect(await person("new@example.com")).toMatchObject({ firstName: null, phone: null });
      expect(await completeSignup({ ticket: ticket!, firstName: "Nora", phone: "not a number" })).toEqual({ ok: false, error: INVALID_PHONE });
      expect(await completeSignup({ ticket: ticket!, firstName: "Nora", phone: "+353 86 123 4567" })).toEqual({ ok: true });
      const p = await person("new@example.com");
      expect(p).toMatchObject({ firstName: "Nora", phone: "+353861234567" });
      expect(p.smsConsentAt).toBeInstanceOf(Date);
    });

    it("typing someone else's address gives a ticket that looks the same and changes nothing", async () => {
      const formId = await live(STEPS);
      const known = await makeContact({ email: "known@example.com", firstName: "Kim" });
      const stranger = await ok({ formId, email: "known@example.com", visitorId: randomUUID() });
      const fresh = await ok({ formId, email: "fresh@example.com" });
      expect(Object.keys(stranger)).toEqual(Object.keys(fresh));
      expect(stranger.ticket!.length).toBe(fresh.ticket!.length);
      expect(await completeSignup({ ticket: stranger.ticket!, firstName: "Mallory", phone: "+353 86 999 9999" })).toEqual({ ok: true });
      expect(await person("known@example.com")).toMatchObject({ firstName: "Kim", phone: null });
      // Their own browser can.
      const own = randomUUID();
      await db.insert(visitors).values({ id: own, contactId: known.id });
      const mine = await ok({ formId, email: "known@example.com", visitorId: own });
      await completeSignup({ ticket: mine.ticket!, firstName: "Kimberly" });
      expect((await person("known@example.com")).firstName).toBe("Kimberly");
    });

    it("refuses old, changed and foreign tickets", async () => {
      const formId = await live(STEPS);
      const { ticket } = await ok({ formId, email: "new@example.com" });
      const c = await person("new@example.com");
      const old = signToken({ k: "f", s: c.id, l: `${formId}.${(Date.now() - 2 * 3_600_000).toString(36)}.a` });
      const other = signToken({ k: "v", s: c.id, l: `${formId}.${Date.now().toString(36)}.a` });
      for (const bad of [old, other, `${ticket}x`, "", signToken({ k: "f", s: c.id })]) expect((await completeSignup({ ticket: bad, firstName: "Eve" })).ok).toBe(false);
      expect((await person("new@example.com")).firstName).toBeNull();
    });
  });

  describe("the prize wheel", () => {
    it("keeps codes and odds on the server, and draws by the odds", async () => {
      const formId = await live({ wheel: { prizes: PRIZES } });
      const shown = JSON.stringify(publicForm((await getForm(formId))!));
      expect(shown).toContain("10% off");
      expect(shown).not.toMatch(/TEA10|weight/);
      const r = await ok({ formId, email: "a@example.com" });
      expect(r.prize).toEqual({ index: 0, label: "10% off", code: "TEA10" });
      expect((await person("a@example.com")).fields).toMatchObject({ wheel_prize: "10% off", wheel_code: "TEA10" });
      await updateForm(formId, { content: { ...defaultContent(), wheel: { prizes: [{ label: "A", weight: 3 }, { label: "B", weight: 1 }] } } });
      let a = 0;
      for (let i = 0; i < 80; i++) if ((await ok({ formId, email: `p${i}@example.com` })).prize!.label === "A") a++;
      expect(a).toBeGreaterThan(42);
      expect(a).toBeLessThan(76);
    });

    it("gives each person one prize, and tells nobody who is already a contact", async () => {
      const formId = await live({ wheel: { prizes: [{ label: "A", weight: 1 }, { label: "B", weight: 1 }, { label: "C", weight: 1 }] } });
      const first = await ok({ formId, email: "a@example.com" });
      for (let i = 0; i < 6; i++) expect(await ok({ formId, email: "A@example.com" })).toEqual(first);
      expect(await db.select().from(formPrizes)).toHaveLength(1);
      await makeContact({ email: "known@example.com" });
      const known = await ok({ formId, email: "known@example.com" });
      expect(Object.keys(known)).toEqual(Object.keys(first));
      // A stranger's spin does not write on the person's card.
      expect((await person("known@example.com")).fields).toEqual({});
      // Their own signup later does, with the prize that was drawn then.
      const own = randomUUID();
      await db.insert(visitors).values({ id: own, contactId: (await person("known@example.com")).id });
      await ok({ formId, email: "known@example.com", visitorId: own });
      expect((await person("known@example.com")).fields).toMatchObject({ wheel_prize: known.prize!.label });
      // The owner takes the prize off the wheel: what was won stays won.
      await updateForm(formId, { content: { ...defaultContent(), wheel: { prizes: [{ label: "X", weight: 1 }, { label: "Y", weight: 1 }] } } });
      expect((await ok({ formId, email: "a@example.com" })).prize).toMatchObject({ index: 0, label: first.prize!.label });
    });

    it("refuses a wheel nobody can win on, and one in a bar", async () => {
      const f = await createForm({ name: "F", kind: "popup" });
      const set = (id: string, prizes: object[]) => updateForm(id, { content: { ...defaultContent(), wheel: { prizes } } });
      await expect(set(f.id, [{ label: "A", weight: 0 }, { label: "B", weight: 0 }])).rejects.toThrow("above 0");
      await expect(set(f.id, [{ label: "A", weight: 1 }])).rejects.toThrow("at least two");
      const bar = await createForm({ name: "B", kind: "bar" });
      await expect(set(bar.id, PRIZES)).rejects.toThrow("fits only in");
    });
  });

  describe("A/B tests of forms", () => {
    it("counts each version since the test began, and follows the rules of the version filled in", async () => {
      const formId = await live({});
      const visit = (variant?: string, visitorId: string = randomUUID()) => recordEvent({ visitorId, kind: "form_view", url: URL_, formId, variant });
      await visit();
      await updateForm(formId, { contentB: { ...defaultContent(), heading: "B", wheel: { prizes: PRIZES } } });
      const f = (await getForm(formId))!;
      expect(f.testStartedAt).toBeInstanceOf(Date);
      expect(publicForm(f).contentB).toMatchObject({ heading: "B", wheel: { labels: ["10% off", "Nothing"] } });
      const [ann, bob] = [randomUUID(), randomUUID()];
      // A form on the page is shown again with every page they open: that is still one person.
      for (let i = 0; i < 3; i++) await visit("a", ann);
      for (let i = 0; i < 3; i++) await visit("b", bob);
      await visit("b");
      await visit("z");
      expect((await ok({ formId, email: "a@example.com", side: "a", visitorId: ann, url: URL_ })).prize).toBeUndefined();
      expect((await ok({ formId, email: "b@example.com", side: "b", visitorId: bob, url: URL_ })).prize).toBeDefined();
      // Signing up twice is one signup, and someone who never saw the version is not part of the test.
      await ok({ formId, email: "b2@example.com", side: "b", visitorId: bob, url: URL_ });
      await ok({ formId, email: "c@example.com", side: "a", visitorId: randomUUID(), url: URL_ });
      expect(await formTestStats(formId, f.testStartedAt)).toEqual({ a: { views: 1, signups: 1 }, b: { views: 2, signups: 1 } });
      // Saving again keeps the numbers. A new test starts from nothing.
      await updateForm(formId, { contentB: { ...defaultContent(), heading: "B2" } });
      expect((await getForm(formId))!.testStartedAt).toEqual(f.testStartedAt);
      await updateForm(formId, { contentB: null });
      await new Promise((r) => setTimeout(r, 5));
      await updateForm(formId, { contentB: defaultContent() });
      expect(await formTestStats(formId, (await getForm(formId))!.testStartedAt)).toEqual({ a: { views: 0, signups: 0 }, b: { views: 0, signups: 0 } });
    });

    it("names a winner only when chance is an unlikely reason", () => {
      expect(ahead({ views: 99, signups: 0 }, { views: 500, signups: 100 })).toBeNull();
      expect(ahead({ views: 1000, signups: 50 }, { views: 1000, signups: 55 })).toBeNull();
      expect(ahead({ views: 1000, signups: 50 }, { views: 1000, signups: 90 })).toBe("b");
      expect(ahead({ views: 1000, signups: 90 }, { views: 1000, signups: 50 })).toBe("a");
      expect(ahead({ views: 200, signups: 0 }, { views: 200, signups: 0 })).toBeNull();
    });
  });

  it("the public address answers with the prize and takes the second step", async () => {
    const formId = await live({ wheel: { prizes: PRIZES }, askFirstName: true, steps: true });
    // Another test file uses up the signups everyone together may make in a minute.
    (globalThis as { __inboxmillSiteHits?: Map<string, number[]> }).__inboxmillSiteHits?.clear();
    const post = async (body: object) => {
      const r = await POST(new Request("https://mail.example.com/api/site/subscribe", { method: "POST", body: JSON.stringify(body) }));
      return { status: r.status, body: await r.json() };
    };
    const one = await post({ form: formId, email: "a@example.com" });
    expect(one).toMatchObject({ status: 200, body: { ok: true, prize: { label: "10% off" }, ticket: expect.any(String) } });
    expect(await post({ form: formId, ticket: one.body.ticket, first_name: "Ann" })).toEqual({ status: 200, body: { ok: true } });
    expect((await person("a@example.com")).firstName).toBe("Ann");
    expect((await post({ ticket: "nonsense" })).status).toBe(400);
  });

  it("puts every buyer in one customer group", async () => {
    await db.insert(shops).values({ url: "https://shop.example.com", consumerKey: "ck", secret: "x", currency: "EUR" });
    const now = new Date();
    let n = 0;
    const buy = (email: string, daysAgo: number, total: string) => storeOrder(wooOrder(++n, email, { date_created_gmt: new Date(now.getTime() - daysAgo * 86_400_000).toISOString().slice(0, 19), total }));
    const plan: Record<string, [number[], string]> = { champion: [[65, 35, 5], "200.00"], loyal: [[65, 35, 5], "20.00"], promising: [[35, 5], "20.00"], fresh: [[3], "20.00"], late: [[100, 70], "20.00"], gone: [[400, 370], "20.00"] };
    const ids: Record<string, string> = {};
    for (const [name, [days, total]] of Object.entries(plan)) {
      ids[name] = (await makeContact({ email: `${name}@example.com` })).id;
      for (const d of days) await buy(`${name}@example.com`, d, total);
    }
    const nobody = await makeContact({ email: "nobody@example.com" });
    await computePredictions(now);
    const group = async (id: string) => (await getPrediction(id))?.group;
    expect(Object.fromEntries(await Promise.all(Object.entries(ids).map(async ([k, id]) => [k, await group(id)])))).toEqual({ champion: "champions", loyal: "loyal", promising: "promising", fresh: "new", late: "at_risk", gone: "lost" });
    expect(await group(nobody.id)).toBeUndefined();
    const counts = await groupCounts();
    expect(counts.champions).toEqual({ people: 1, spentCents: 60000 });
    expect(Object.values(counts).reduce((s, x) => s + x.people, 0)).toBe(6);
    const f = parseFilter({ version: 1, match: "all", conditions: [{ type: "customer_group", group: "champions" }] });
    expect(await countRecipients(f)).toBe(1);
    expect(describeFilter(f)).toContain('are in the customer group "Champions"');
    expect(() => parseFilter({ version: 1, match: "all", conditions: [{ type: "customer_group", group: "kings" }] })).toThrow();
    // Counted before groups existed: nobody is in one until the next night.
    await db.update(predictions).set({ customerGroup: null });
    expect((await groupCounts()).champions.people).toBe(0);
  });
});
