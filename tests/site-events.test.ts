import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { siteEvents, visitors } from "@/db/schema";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";
import { createForm, updateForm, setFormStatus } from "@/lib/site/forms";
import { subscribe } from "@/lib/site/subscribe";
import { addSite, listSites, removeSite } from "@/lib/site/sites";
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
    expect(await addSite("https://Shop.Example.com/some/page")).toEqual({ ok: true, host: "shop.example.com" });
  });

  it("records activity only from the sites the owner named", async () => {
    expect(await recordEvent({ visitorId: V, kind: "page_view", url: "https://instagram.example.net/x" })).toBe(false);
    expect(await withIdentity("https://instagram.example.net/x", (await makeContact()).id)).toBe("https://instagram.example.net/x");
    expect(await addSite("not a site")).toMatchObject({ ok: false });
    expect(await addSite("localhost:4000")).toEqual({ ok: true, host: "localhost:4000" });
    expect(await listSites()).toEqual(["localhost:4000", "shop.example.com"]);
    await removeSite("shop.example.com");
    expect(await recordEvent({ visitorId: V, kind: "page_view", url: "https://shop.example.com/" })).toBe(false);
    expect(await db.select().from(siteEvents)).toHaveLength(0);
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

  it("records carts, with or without the product, and checkouts", async () => {
    expect(await recordEvent({ visitorId: V, kind: "add_to_cart", url: "https://shop.example.com/teas/sencha", product: { id: "sku-1", name: "Sencha", price: "12.5" } })).toBe(true);
    expect(await recordEvent({ visitorId: V, kind: "add_to_cart", url: "https://shop.example.com/teas" })).toBe(true);
    expect(await recordEvent({ visitorId: V, kind: "checkout", url: "https://shop.example.com/checkout", product: { id: "ignored" } })).toBe(true);
    const rows = await db.select().from(siteEvents).orderBy(siteEvents.createdAt);
    expect(rows.map((r) => [r.kind, r.product?.id ?? null])).toEqual([["add_to_cart", "sku-1"], ["add_to_cart", null], ["checkout", null]]);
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
    await subscribe({ formId: f.id, email: "joined@example.com", visitorId: V, url: "https://shop.example.com/a?x=1" });
    await recordEvent({ visitorId: V, kind: "page_view", url: "https://shop.example.com/b" });
    const [c] = await db.select().from((await import("@/db/schema")).contacts);
    const activity = await contactActivity(c.id);
    expect(activity.map((a) => a.kind).sort()).toEqual(["form_submit", "form_view", "page_view", "page_view"]);
    expect((await formStats()).get(f.id)).toEqual({ views: 2, signups: 1 });
  });

  it("an email link names the visitor only with a fresh signed token for that purpose", async () => {
    const p = await makeContact({ email: "clicker@example.com" });
    await recordEvent({ visitorId: V, kind: "page_view", url: "https://shop.example.com/a" });
    expect(await identifyByToken(V, signToken({ k: "u", s: p.id }))).toBe(false);
    expect(await identifyByToken(V, signToken({ k: "v", s: p.id }))).toBe(false); // no issue time
    expect(await identifyByToken(V, signToken({ k: "v", s: p.id, l: (Date.now() - 8 * 86_400_000).toString(36) }))).toBe(false); // too old
    expect(await identifyByToken(V, "garbage")).toBe(false);
    expect(await identifyByToken(V, identifyToken(p.id))).toBe(true);
    // What the browser did before anyone knew who it was stays anonymous: the link may have been forwarded.
    expect(await contactActivity(p.id)).toHaveLength(0);
    await recordEvent({ visitorId: V, kind: "page_view", url: "https://shop.example.com/b" });
    expect((await contactActivity(p.id)).map((a) => a.url)).toEqual(["https://shop.example.com/b"]);
  });

  it("a link cannot move a known visitor to someone else's contact", async () => {
    const victim = await makeContact({ email: "victim@example.com" });
    const attacker = await makeContact({ email: "attacker@example.com" });
    expect(await identifyByToken(V, identifyToken(victim.id))).toBe(true);
    expect(await identifyByToken(V, identifyToken(attacker.id))).toBe(false);
    await recordEvent({ visitorId: V, kind: "page_view", url: "https://shop.example.com/private" });
    expect(await contactActivity(attacker.id)).toHaveLength(0);
    expect(await contactActivity(victim.id)).toHaveLength(1);
  });

  it("adds the token only to links that lead to a site running the script", async () => {
    const p = await makeContact();
    await recordEvent({ visitorId: V, kind: "page_view", url: "https://shop.example.com/a" });
    const tagged = await withIdentity("https://shop.example.com/teas?x=a%20b/c&sig=Zm9v%2Bbar#top", p.id);
    expect(tagged.startsWith("https://shop.example.com/teas?x=a%20b/c&sig=Zm9v%2Bbar&_im=")).toBe(true); // the owner's own query is left exactly as written
    const u = new URL(tagged);
    expect(u.hash).toBe("#top");
    expect((await withIdentity("https://shop.example.com/teas", p.id)).startsWith("https://shop.example.com/teas?_im=")).toBe(true);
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
      expect(urls.find((u) => u!.includes("news.example.org"))).toBe("https://news.example.org/story?utm_source=inboxmill&utm_medium=email&utm_campaign=links");
    } finally {
      await smtp.stop();
    }
  });
});
