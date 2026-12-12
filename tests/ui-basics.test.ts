import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { leavesPage, splitQuestion } from "@/lib/ui";

const ROOT = path.resolve(__dirname, "..");
function files(dir: string): string[] {
  return readdirSync(path.join(ROOT, dir)).flatMap((n) => {
    const rel = `${dir}/${n}`;
    return statSync(path.join(ROOT, rel)).isDirectory() ? files(rel) : [rel];
  });
}
const read = (f: string) => readFileSync(path.join(ROOT, f), "utf8");
const screens = [...files("app"), ...files("components")].filter((f) => f.endsWith(".tsx"));

describe("a question before something is done", () => {
  it("puts the question on top and the rest under it", () => {
    expect(splitQuestion("Delete this draft? This cannot be undone.")).toEqual({ title: "Delete this draft?", body: "This cannot be undone." });
  });
  it("keeps a lone question whole", () => {
    expect(splitQuestion("Delete this draft?")).toEqual({ title: "Delete this draft?", body: "" });
  });
  it("keeps text without a question whole", () => {
    expect(splitQuestion("Nothing to ask. Go on.")).toEqual({ title: "Nothing to ask. Go on.", body: "" });
  });
  it("is never the browser's own box", () => {
    const own = screens.filter((f) => /(?<![\w.])(window\.)?(confirm|alert|prompt)\(/.test(read(f)));
    expect(own).toEqual([]);
  });
});

describe("a click that leaves the page", () => {
  const here = "https://app.example.com/forms/1?x=1";
  const plain = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
  const link = (href: string, more: { target?: string; download?: boolean } = {}) => ({ href, target: "", download: false, ...more });
  it("is one on a link to another page of the app, and says where to", () => {
    expect(leavesPage(plain, link("https://app.example.com/campaigns?status=sent#top"), here)).toBe("/campaigns?status=sent#top");
  });
  it.each([
    ["the same page", plain, link("https://app.example.com/forms/1?x=1#part")],
    ["another site, where the browser asks", plain, link("https://example.org/")],
    ["a new tab", plain, link("https://app.example.com/campaigns", { target: "_blank" })],
    ["a download", plain, link("https://app.example.com/export", { download: true })],
    ["cmd and click", { ...plain, metaKey: true }, link("https://app.example.com/campaigns")],
    ["the middle button", { ...plain, button: 1 }, link("https://app.example.com/campaigns")],
  ])("is not %s", (_, click, to) => {
    expect(leavesPage(click, to, here)).toBeNull();
  });
});

describe("every page", () => {
  it("names itself in the browser tab", () => {
    const silent = files("app").filter((f) => f.endsWith("/page.tsx") && !/export (const|async function) generateMetadata/.test(read(f)));
    expect(silent).toEqual([]);
  });
});

describe("label colours", () => {
  const css = read("app/globals.css");
  const colour = (n: string) => css.match(new RegExp(`--color-${n}: (#[0-9a-f]{6})`))![1];
  const light = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: string, b: string) => {
    const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  it.each([["leaf", "leaf-soft"], ["stamp", "stamp-soft"], ["blue", "blue-soft"], ["muted", "mist"], ["muted", "surface"]])("%s is readable on %s", (text, back) => {
    expect(contrast(colour(text), colour(back))).toBeGreaterThanOrEqual(4.5);
  });
});
