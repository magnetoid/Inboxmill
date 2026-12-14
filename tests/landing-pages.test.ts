// Pages of the owner's own for signing up, on this app's address.
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { stopBoss } from "@/lib/queue";
import { createPage, getPage, livePage, setPageStatus, slugOf, updatePage } from "@/lib/pages/service";
import { pagePreview } from "@/lib/pages/render";
import { createForm, setFormStatus, updateForm } from "@/lib/site/forms";
import { isOwnSite } from "@/lib/site/sites";
import { subscribe } from "@/lib/site/subscribe";
import { GET } from "@/app/p/[slug]/route";
import { baseUrl } from "@/lib/workspace/context";
import { resetDb } from "./helpers/db";

afterAll(stopBoss);
beforeEach(resetDb);

const BROWSER = "Mozilla/5.0 (Macintosh) Safari/605";
const open = (slug: string, headers: Record<string, string> = {}) => GET(new Request(`http://x/p/${slug}`, { headers: { "user-agent": BROWSER, ...headers } }), { params: Promise.resolve({ slug }) });
async function live(name = "Spring teas") {
  const f = await createForm({ name: "Box", kind: "embedded" });
  await updateForm(f.id, { confirm: false });
  await setFormStatus(f.id, "live");
  const p = await createPage({ name, form: f.id });
  expect(await setPageStatus(p.id, "live")).toEqual({ ok: true });
  return { f, p };
}

describe("landing pages", () => {
  it("get an address from their name, and never the same one twice", async () => {
    expect(slugOf("Čajevi & šolje Đorđa")).toBe("cajevi-solje-djordja");
    expect(slugOf("!!!")).toBe("");
    const [a, b, c] = [await createPage({ name: "Spring teas" }), await createPage({ name: "Spring teas" }), await createPage({ name: "茶" })];
    expect([a.slug, b.slug, c.slug]).toEqual(["spring-teas", "spring-teas-2", "page"]);
    await expect(updatePage(b.id, { slug: "spring-teas" })).rejects.toThrow(/Another page/);
    for (const bad of ["a b", "-a", "a/b", "", "a-"]) await expect(updatePage(b.id, { slug: bad })).rejects.toThrow();
    expect((await updatePage(b.id, { slug: " Summer " })).slug).toBe("summer");
  });

  it("start with words and a form of their own, and go live once that form is live", async () => {
    const p = await createPage({ name: "Launch" });
    expect(p.blocks.map((b) => b.type)).toEqual(["heading", "text", "form"]);
    expect(await setPageStatus(p.id, "live")).toMatchObject({ ok: false });
    expect((await open("launch")).status).toBe(404);
    const form = (p.blocks[2] as { form: string }).form;
    await updateForm(form, { confirm: false });
    await setFormStatus(form, "live");
    expect(await setPageStatus(p.id, "live")).toEqual({ ok: true });
    expect((await open("launch")).status).toBe(200);
    await setPageStatus(p.id, "paused");
    expect(await livePage("launch")).toBeNull();
    expect((await open("launch")).status).toBe(404);
  });

  it("refuse a popup as their form, and a change that would break a live page", async () => {
    const popup = await createForm({ name: "Pop", kind: "popup" });
    await expect(createPage({ name: "X", form: popup.id })).rejects.toThrow(/stands on the page/);
    const { p } = await live();
    await expect(updatePage(p.id, { blocks: [{ id: "f", type: "form", form: popup.id }] })).rejects.toThrow(/live first/);
    await expect(updatePage(p.id, { blocks: [] })).rejects.toThrow(/empty/);
    expect((await getPage(p.id))!.blocks).toHaveLength(3);
  });

  it("run nothing but our own script, whatever the owner wrote", async () => {
    const { p, f } = await live();
    await updatePage(p.id, {
      title: "</title><script>alert(1)</script>",
      description: '"><img src=x onerror=alert(2)>',
      blocks: [{ id: "h", type: "heading", text: "Hi {{first_name|friend}}" }, { id: "x", type: "html", html: "<b>ok</b><script>alert(3)</script><img src=x onerror=alert(4)>" }, { id: "f", type: "form", form: f.id }],
    });
    const res = await open("spring-teas");
    const html = await res.text();
    expect(html.match(/<script/g)).toHaveLength(1);
    expect(html).toContain('<script src="/s.js" defer></script>');
    expect(html).toContain(`data-inboxmill-form="${f.id}"`);
    expect(html).toContain("Hi friend");
    expect(html.replace(/"[^"]*"/g, '""')).not.toMatch(/onerror/);
    expect(html).not.toContain("alert(4)");
    expect(html).toMatch(/^<!DOCTYPE html>/);
    const csp = res.headers.get("content-security-policy")!;
    expect(csp).toContain("script-src 'self';");
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
  });

  it("count visits without robots, prefetches and the owner, and signups made there", async () => {
    const { p, f } = await live();
    await open("spring-teas");
    await open("spring-teas", { "user-agent": "Googlebot/2.1" });
    await open("spring-teas", { "sec-purpose": "prefetch" });
    await open("spring-teas", { cookie: "better-auth.session_token=x.y" });
    const url = `${await baseUrl()}/p/spring-teas`;
    expect(await isOwnSite(url)).toBe(true);
    expect(await isOwnSite(`${await baseUrl()}/campaigns`)).toBe(false);
    expect(await isOwnSite("https://elsewhere.example.com/p/spring-teas")).toBe(false);
    await subscribe({ formId: f.id, email: "a@example.com", url: `${url}?utm_source=x` });
    await subscribe({ formId: f.id, email: "b@example.com", url: "https://shop.example.com/" });
    expect(await getPage(p.id)).toMatchObject({ views: 1, signups: 1 });
  });

  it("the preview shows the form before it is live", async () => {
    const p = await createPage({ name: "Launch" });
    const html = await pagePreview(p);
    expect(html).toContain('data-mode="preview"');
    expect(html).toContain("Join our letter");
  });
});
