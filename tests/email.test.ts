import { describe, expect, it } from "vitest";
import { verifyToken } from "@/lib/crypto";
import { applyMerge, type MergeContact } from "@/lib/email/merge";
import { extractLinks, prepareForRecipient } from "@/lib/email/tracking";
import { parseBlocks, type Block } from "@/lib/email/blocks";
import { htmlToText, renderBlocks } from "@/lib/email/render";

const APP = "http://localhost:3999";
const c = (o: Partial<MergeContact>): MergeContact => ({ email: "ana@example.com", firstName: null, lastName: null, fields: {}, ...o });
const tokenAfter = (html: string, prefix: string) => [...html.matchAll(new RegExp(`${prefix}([A-Za-z0-9_.-]+)`, "g"))].map((m) => m[1]);

describe("applyMerge", () => {
  it("fallback, missing and escaping", () => {
    expect(applyMerge("Hi {{first_name|there}}", c({}), "html")).toBe("Hi there");
    expect(applyMerge("Hi {{first_name}}!", c({}), "html")).toBe("Hi !");
    expect(applyMerge("{{first_name}}", c({ firstName: "<b>Al</b>" }), "html")).toBe("&lt;b&gt;Al&lt;/b&gt;");
    expect(applyMerge("{{first_name}}", c({ firstName: "<b>Al</b>" }), "none")).toBe("<b>Al</b>");
    expect(applyMerge("{{nonsense}}", c({}), "html")).toBe("");
  });
  it("knows email, last name and extra fields", () => {
    expect(applyMerge("{{ email }} {{last_name|x}} {{fields.city}} {{fields.size|M}}", c({ lastName: "Ruiz", fields: { city: "Rome" } }), "none")).toBe("ana@example.com Ruiz Rome M");
  });
});

describe("prepareForRecipient", () => {
  const html = `<html><body><a href="https://shop.example.com/tea">Tea</a> <a href="mailto:hi@example.com">Mail</a> <a href="tel:+353">Call</a> <a href="#top">Top</a> <p>Hi {{first_name|there}}</p></body></html>`;
  const linkIds = new Map([["https://shop.example.com/tea", "link-1"]]);
  const out = () => prepareForRecipient({ base: "http://localhost:3999", html, subject: "For {{first_name|you}}", contact: c({ firstName: "Ana" }), sendId: "send-1", linkIds });

  it("links are rewritten, mailto and tel are not", () => {
    const r = out();
    expect(r.html).not.toContain('href="https://shop.example.com/tea"');
    const [tok] = tokenAfter(r.html, `${APP}/t/c/`);
    expect(verifyToken(tok)).toEqual({ k: "c", s: "send-1", l: "link-1" });
    expect(r.html).toContain('href="mailto:hi@example.com"');
    expect(r.html).toContain('href="tel:+353"');
    expect(r.html).toContain('href="#top"');
  });

  it("merges the body and subject", () => {
    const r = out();
    expect(r.subject).toBe("For Ana");
    expect(r.html).toContain("Hi Ana");
  });

  it("every email gets pixel, unsubscribe link and one-click headers", () => {
    const r = out();
    const [pixel] = tokenAfter(r.html, `${APP}/t/o/`);
    expect(verifyToken(pixel)).toEqual({ k: "o", s: "send-1" });
    expect(r.html.indexOf("/t/o/")).toBeLessThan(r.html.indexOf("</body>"));
    const [u] = tokenAfter(r.html, `${APP}/u/`);
    expect(verifyToken(u)).toEqual({ k: "u", s: "send-1" });
    expect(r.html).toContain(">Unsubscribe</a>");
    const [h] = tokenAfter(r.headers["List-Unsubscribe"], `${APP}/api/unsubscribe/`);
    expect(verifyToken(h)).toEqual({ k: "u", s: "send-1" });
    expect(r.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(r.text).toContain("Unsubscribe");
    expect(r.text).toContain(`${APP}/u/`);
  });

  it("pasted HTML with {{unsubscribe_url}} gets no second footer", () => {
    const r = prepareForRecipient({ base: "http://localhost:3999",
      html: `<html><body><p>Bye</p><a href="{{unsubscribe_url}}">Leave this list</a></body></html>`,
      subject: "s",
      contact: c({}),
      sendId: "send-2",
      linkIds: new Map(),
    });
    expect(r.html).toContain(`href="${APP}/u/`);
    expect(r.html).not.toContain(">Unsubscribe</a>");
    expect(r.html.match(/\/u\//g)).toHaveLength(1);
  });

  it("works on HTML without a body tag", () => {
    const r = prepareForRecipient({ base: "http://localhost:3999", html: "<p>Short</p>", subject: "s", contact: c({}), sendId: "s3", linkIds: new Map() });
    expect(r.html).toContain("/t/o/");
    expect(r.html).toContain(">Unsubscribe</a>");
  });
});

describe("extractLinks", () => {
  it("returns unique http(s) links in order", () => {
    expect(extractLinks(`<a href="https://a.example.com">1</a><a href='http://b.example.com/x?y=1&amp;z=2'>2</a><a href="https://a.example.com">3</a><a href="mailto:x@example.com">m</a><a href="{{unsubscribe_url}}">u</a>`)).toEqual([
      "https://a.example.com",
      "http://b.example.com/x?y=1&amp;z=2",
    ]);
  });
});

describe("blocks", () => {
  const blocks: Block[] = [
    { id: "1", type: "heading", text: "Winter teas", align: "center" },
    { id: "2", type: "text", text: "First paragraph with [a link](https://shop.example.com/a).\n\nSecond <script>alert(1)</script> paragraph." },
    { id: "3", type: "image", src: "https://img.example.com/x.png", alt: "Tea tin", href: "https://shop.example.com/tin" },
    { id: "4", type: "button", label: "Shop now", href: "https://shop.example.com/" },
    { id: "5", type: "divider" },
    { id: "6", type: "spacer", size: "m" },
  ];

  it("renderBlocks output contains each block and no script", async () => {
    const html = await renderBlocks(blocks, { previewText: "New teas are in" });
    expect(html).toContain("Winter teas");
    expect(html).toContain('href="https://shop.example.com/a"');
    expect(html).toContain("Second");
    expect(html).toContain('src="https://img.example.com/x.png"');
    expect(html).toContain("Shop now");
    expect(html).toContain("<hr");
    expect(html).toContain("New teas are in");
    expect(html).toContain("600");
    expect(html).not.toContain("<script");
    expect(htmlToText(html)).toContain("Winter teas");
    expect(htmlToText(html)).not.toMatch(/<(p|a|td|table|div|img|hr)\b/);
    expect(htmlToText(html)).toContain("a link (https://shop.example.com/a)");
  });

  it("shrinks on narrow screens instead of forcing 600px", async () => {
    const html = await renderBlocks(blocks, {});
    expect(html).toContain("max-width:600px");
    expect(html).not.toMatch(/width="600"/);
  });

  it("parseBlocks refuses javascript: URLs", () => {
    expect(() => parseBlocks([{ id: "x", type: "button", label: "Go", href: "javascript:alert(1)" }])).toThrow();
    expect(() => parseBlocks([{ id: "x", type: "image", src: "data:image/png;base64,AA", alt: "" }])).toThrow();
    expect(parseBlocks(blocks)).toHaveLength(6);
  });

  it("text links with javascript: stay plain text", async () => {
    const html = await renderBlocks([{ id: "1", type: "text", text: "[click](javascript:alert(1))" }], {});
    expect(html).not.toContain("javascript:");
  });
});

describe("links with personal fields", () => {
  it("are left untracked and filled in for each person", async () => {
    const { extractLinks, prepareForRecipient } = await import("@/lib/email/tracking");
    const html = `<a href="https://shop.example.com/cart?e={{email}}">Cart</a> <a href="https://shop.example.com/teas">Teas</a>`;
    expect(extractLinks(html)).toEqual(["https://shop.example.com/teas"]);
    const out = prepareForRecipient({ base: "http://localhost:3999",
      html,
      subject: "Hi",
      contact: { email: "ana@example.com", firstName: "Ana", lastName: null, fields: {} },
      sendId: "11111111-1111-4111-8111-111111111111",
      linkIds: new Map([["https://shop.example.com/teas", "22222222-2222-4222-8222-222222222222"]]),
    });
    expect(out.html).toContain('href="https://shop.example.com/cart?e=ana@example.com"');
    expect(out.html).not.toContain("{{email}}");
  });
});
