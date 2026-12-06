import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { siteEvents, visitors } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { createForm, updateForm, setFormStatus } from "@/lib/site/forms";
import { subscribe, resetSignupLimits } from "@/lib/site/subscribe";
import { contactActivity, formStats, identifyByToken, identifyToken, pruneSiteEvents, recordEvent, siteSeen, withIdentity } from "@/lib/site/events";
import { signToken } from "@/lib/crypto";
import { stopBoss } from "@/lib/queue";
import { startFakeSmtp } from "./helpers/smtp";
import { saveProvider } from "@/lib/providers";
import { createCampaign, updateCampaign } from "@/lib/campaigns/service";
import { runCampaign, startCampaign } from "@/lib/campaigns/send";
import { recordClick } from "@/lib/campaigns/events";
import { verifyToken } from "@/lib/crypto";

const V = "11111111-1111-4111-8111-111111111111";
const V2 = "22222222-2222-4222-8222-222222222222";

describe("website activity", () => {
  beforeEach(async () => {
    await resetDb();
    resetSignupLimits();
  });
  afterAll(stopBoss);

  it("records page and product views without the query string", async () => {
    expect(await recordEvent({ visitorId: V, kind: "page_view", url: "https://shop.example.com/teas?email=a@example.com#top", title: "Teas" })).toBe(true);
    expect(await recordEvent({ visitorId: V, kind: "product_view", url: "https://shop.example.com/teas/sencha", product: { id: "sku-1", name: "Sencha", price: 12.5, url: "https://shop.example.com/teas/sencha", image: "https://shop.example.com/i.jpg" } })).toBe(true);
    const rows = await db.select().from(siteEvents).orderBy(siteEvents.createdAt);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ kind: "page_view", url: "https://shop.example.com/teas", title: "Teas", contactId: null });
    expect(rows[1].product).toMatchObject({ id: "sku-1", name: "Sencha", price: 12.5 });
    expect(await db.select().from(visitors)).toHaveLength(1);
    expect(await siteSeen()).toMatchObject({ hosts: ["shop.example.com"] });
  });

  it("drops what it cannot use", async () => {
    for (const bad of [
      { visitorId: "nope", kind: "page_view", url: "https://shop.example.com/" },
      { visitorId: V, kind: "bought_everything", url: "https://shop.example.com/" },
      { visitorId: V, kind: "page_view", url: "javascript:alert(1)" },
      { visitorId: V, kind: "page_view", url: "not a url" },
    ]) expect(await recordEvent(bad as never)).toBe(false);
    expect(await db.select().from(siteEvents)).toHaveLength(0);
    await recordEvent({ visitorId: V, kind: "page_view", url: "https://shop.example.com/" + "a".repeat(5000), title: "t".repeat(5000) });
    const [row] = await db.select().from(siteEvents);
    expect(row.url.length).toBeLessThanOrEqual(2000);
    expect(row.title!.length).toBeLessThanOrEqual(300);
  });

  it("a signup joins the visitor's earlier activity to the contact, and counts for the form", async () => {
    const f = await createForm({ name: "Bar", kind: "bar" });
    await updateForm(f.id, { confirm: false });
    await setFormStatus(f.id, "live");
    await recordEvent({ visitorId: V, kind: "page_view", url: "https://shop.example.com/a" });
    await recordEvent({ visitorId: V, kind: "form_view", url: "https://shop.example.com/a", formId: f.id });
    await recordEvent({ visitorId: V2, kind: "form_view", url: "https://shop.example.com/a", formId: f.id });
    await subscribe({ formId: f.id, email: "joined@example.com", visitorId: V });
    await recordEvent({ visitorId: V, kind: "page_view", url: "https://shop.example.com/b" });
    const [c] = await db.select().from((await import("@/db/schema")).contacts);
    const activity = await contactActivity(c.id);
    expect(activity.map((a) => a.kind).sort()).toEqual(["form_submit", "form_view", "page_view", "page_view"]);
    expect((await formStats()).get(f.id)).toEqual({ views: 2, signups: 1 });
  });

  it("an email link names the visitor only with a signed token for that purpose", async () => {
    const p = await makeContact({ email: "clicker@example.com" });
    await recordEvent({ visitorId: V, kind: "page_view", url: "https://shop.example.com/a" });
    expect(await identifyByToken(V, signToken({ k: "u", s: p.id }))).toBe(false);
    expect(await identifyByToken(V, "garbage")).toBe(false);
    expect(await contactActivity(p.id)).toHaveLength(0);
    expect(await identifyByToken(V, identifyToken(p.id))).toBe(true);
    expect(await contactActivity(p.id)).toHaveLength(1);
  });

  it("adds the token only to links that lead to a site running the script", async () => {
    const p = await makeContact();
    await recordEvent({ visitorId: V, kind: "page_view", url: "https://shop.example.com/a" });
    const tagged = await withIdentity("https://shop.example.com/teas?x=1#top", p.id);
    const u = new URL(tagged);
    expect(u.searchParams.get("x")).toBe("1");
    expect(u.hash).toBe("#top");
    expect(await identifyByToken(V2, u.searchParams.get("_im")!)).toBe(true);
    expect(await withIdentity("https://elsewhere.example.org/page", p.id)).toBe("https://elsewhere.example.org/page");
  });

  it("removes activity older than 180 days", async () => {
    await recordEvent({ visitorId: V, kind: "page_view", url: "https://shop.example.com/old" });
    await db.update(siteEvents).set({ createdAt: new Date(Date.now() - 181 * 86_400_000) });
    await recordEvent({ visitorId: V, kind: "page_view", url: "https://shop.example.com/new" });
    expect(await pruneSiteEvents()).toBe(1);
    expect((await db.select().from(siteEvents)).map((r) => r.url)).toEqual(["https://shop.example.com/new"]);
  });

  it("a click in an email carries the reader's identity to a shop that runs the script, and nowhere else", async () => {
    const smtp = await startFakeSmtp();
    try {
      await saveProvider({ kind: "smtp", host: "127.0.0.1", port: smtp.port, secure: false, user: "", password: "", fromName: "Shop", fromEmail: "shop@example.com", ratePerSecond: 1000 });
      const p = await makeContact({ email: "reader@example.com" });
      await recordEvent({ visitorId: V, kind: "page_view", url: "https://shop.example.com/" });
      const c = await updateCampaign((await createCampaign("Links")).id, {
        subject: "Hi",
        blocks: [{ id: "a", type: "button", label: "Shop", href: "https://shop.example.com/teas" }, { id: "b", type: "button", label: "News", href: "https://news.example.org/story" }],
      });
      await startCampaign(c.id);
      await runCampaign(c.id, { sleep: async () => {} });
      const tokens = [...smtp.messages[0].html.matchAll(/\/t\/c\/([^"]+)"/g)].map((m) => verifyToken(m[1])!);
      const urls = await Promise.all(tokens.map((t) => recordClick(t.s, t.l!)));
      const shop = new URL(urls.find((u) => u!.includes("shop.example.com"))!);
      expect(shop.pathname).toBe("/teas");
      expect(await identifyByToken(V2, shop.searchParams.get("_im")!)).toBe(true);
      expect((await db.select().from(visitors)).find((v) => v.id === V2)?.contactId).toBe(p.id);
      expect(urls.find((u) => u!.includes("news.example.org"))).toBe("https://news.example.org/story");
    } finally {
      await smtp.stop();
    }
  });
});
