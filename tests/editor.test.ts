import { beforeEach, describe, expect, it } from "vitest";
import { parseBlocks, type Block } from "@/lib/email/blocks";
import { getBrand, saveBrand } from "@/lib/email/brand";
import { renderBlocks } from "@/lib/email/render";
import { deleteTemplate, listTemplates, saveTemplate, STARTERS } from "@/lib/email/templates";
import { extractLinks } from "@/lib/email/tracking";
import { copyBlock, findBlock, insertBlock, moveBlock, removeBlock, replaceBlock } from "@/lib/email/tree";
import { campaignHtml, createCampaign, duplicateCampaign, updateCampaign } from "@/lib/campaigns/service";
import { createKey } from "@/lib/mcp/keys";
import { resetDb } from "./helpers/db";
import { call, connect } from "./helpers/mcp";

const t = (id: string): Block => ({ id, type: "text", text: id });
const cols = (id: string, ...c: string[][]): Block => ({ id, type: "columns", columns: c.map((x) => x.map((i) => t(i) as never)) });
const ids = (bs: Block[]): unknown[] => bs.map((b) => (b.type === "columns" ? { [b.id]: b.columns.map((c) => c.map((x) => x.id)) } : b.id));

describe("moving blocks", () => {
  const start = [t("a"), cols("c", ["x"], ["y", "z"]), t("b")];
  it("up, down, in and out of columns", () => {
    expect(ids(moveBlock(start, "a", "root", 3))).toEqual([{ c: [["x"], ["y", "z"]] }, "b", "a"]);
    expect(ids(moveBlock(start, "b", "root", 0))).toEqual(["b", "a", { c: [["x"], ["y", "z"]] }]);
    expect(ids(moveBlock(start, "a", "c:0", 1))).toEqual([{ c: [["x", "a"], ["y", "z"]] }, "b"]);
    expect(ids(moveBlock(start, "z", "root", 0))).toEqual(["z", "a", { c: [["x"], ["y"]] }, "b"]);
    expect(ids(moveBlock(start, "y", "c:1", 2))).toEqual(["a", { c: [["x"], ["z", "y"]] }, "b"]);
  });
  it("never puts columns in columns, and loses nothing", () => {
    expect(moveBlock(start, "c", "c:0", 0)).toBe(start);
    expect(insertBlock(start, cols("d", [], []), "c:0", 0)).toBe(start);
    expect(moveBlock(start, "nope", "root", 0)).toBe(start);
  });
  it("finds, replaces, removes and copies, however deep", () => {
    expect(findBlock(start, "z")).toMatchObject({ place: "c:1", index: 1, count: 2 });
    expect(findBlock(replaceBlock(start, { id: "x", type: "divider" }), "x")!.block.type).toBe("divider");
    expect(ids(removeBlock(start, "x"))).toEqual(["a", { c: [[], ["y", "z"]] }, "b"]);
    let n = 0;
    expect(ids([copyBlock(start[1], () => `n${n++}`)])).toEqual([{ n0: [["n1"], ["n2", "n3"]] }]);
  });
});

describe("rich content", () => {
  const rich = (html: string) => (parseBlocks([{ id: "1", type: "text", text: "", html }])[0] as { html: string }).html;
  it("keeps formatting and drops anything that can do harm", () => {
    expect(rich("<p>Hi <strong>{{first_name|there}}</strong></p>")).toBe("<p>Hi <strong>{{first_name|there}}</strong></p>");
    const bad = rich('<p onclick="x()">a<script>alert(1)</script><a href="javascript:alert(1)">b</a><img src=x onerror=y><iframe src="https://e.example"></iframe></p>');
    expect(bad).not.toMatch(/script|onclick|onerror|iframe|img/i);
    expect(rich('<a href="java&#115;cript:x">b</a>')).toBe("<a>b</a>");
    const html = (parseBlocks([{ id: "1", type: "html", html: '<table bgcolor="#fff"><tr><td style="color:red">x</td></tr></table><form action="https://e.example"><input></form><script>1</script><a href="data:text/html,x">y</a>' }])[0] as { html: string }).html;
    expect(html).toContain("color:red");
    expect(html).not.toMatch(/<form|<input|script|data:/);
  });
  it("is cleaned again when it goes out, whatever is in the database", async () => {
    const out = await renderBlocks([{ id: "1", type: "text", text: "", html: "<p>a</p><script>1</script>" }, { id: "2", type: "html", html: "<script>2</script>ok" }], {});
    expect(out).not.toContain("<script");
  });
  it("links everywhere can be tracked", async () => {
    const out = await renderBlocks(
      parseBlocks([
        { id: "1", type: "text", text: "", html: '<p><a href="https://a.example/1?x=1&amp;y=2">a</a></p>' },
        { id: "2", type: "html", html: '<a href="https://a.example/2">b</a>' },
        { id: "3", type: "columns", columns: [[{ id: "4", type: "button", label: "c", href: "https://a.example/3" }], [{ id: "5", type: "product", name: "Tea", href: "https://a.example/4" }]] },
        { id: "6", type: "social", links: [{ network: "instagram", url: "https://a.example/5" }] },
      ]),
      {},
    );
    const links = extractLinks(out);
    for (const n of [1, 2, 3, 4, 5]) expect(links.some((l) => l.startsWith(`https://a.example/${n}`))).toBe(true);
  });
  it("what is stored can always be read again, so a preview never leaves a block out", () => {
    expect(() => parseBlocks([{ id: "1", type: "html", html: `<p>hidden</p>${"&".repeat(99_900)}` }])).toThrow();
    expect(() => parseBlocks([{ id: "1", type: "text", text: "", html: "&".repeat(59_000) }])).toThrow();
    const ok = parseBlocks([{ id: "1", type: "html", html: "<p>a & b</p>" }]);
    expect(parseBlocks(ok)).toEqual(ok);
  });
  it("refuses bad links and colours, and columns in columns", () => {
    expect(() => parseBlocks([{ id: "1", type: "product", name: "x", href: "javascript:x" }])).toThrow();
    expect(() => parseBlocks([{ id: "1", type: "divider", style: { color: "red;}" } }])).toThrow();
    expect(() => parseBlocks([cols("a", [], []), { ...cols("b", [], []), columns: [[cols("c", [], [])], []] }])).toThrow();
  });
});

describe("brand, styles and templates", () => {
  beforeEach(resetDb);
  it("an email takes the brand's look, and its own over that", async () => {
    expect(await saveBrand({ theme: { accent: "red" } })).toMatchObject({ ok: false });
    expect(await saveBrand({ theme: { accent: "#112233", ink: "#445566" }, logo: "https://img.example/logo.png", footer: "Tea Shop\n1 Main St" })).toEqual({ ok: true });
    const c = await createCampaign("x");
    await updateCampaign(c.id, { blocks: [{ id: "1", type: "button", label: "Go", href: "https://a.example" }, t("2")], styles: { accent: "#abcdef" } });
    const copy = await duplicateCampaign(c.id);
    const html = await campaignHtml(copy);
    expect(html).toContain("#abcdef");
    expect(html).not.toContain("#112233");
    expect(html).toContain("#445566");
    expect(html).toContain("logo.png");
    expect(html).toContain("1 Main St");
    expect((await getBrand()).footer).toContain("Tea Shop");
  });
  it("templates are saved, listed and deleted, and the starters are valid", async () => {
    for (const s of STARTERS) expect(parseBlocks(s.blocks)).toHaveLength(s.blocks.length);
    const saved = await saveTemplate("Mine", [t("1")], { accent: "#abcdef" });
    expect((await listTemplates()).map((x) => [x.name, x.styles])).toEqual([["Mine", { accent: "#abcdef" }]]);
    await deleteTemplate(saved.id);
    expect(await listTemplates()).toEqual([]);
  });
  it("agents can use the new blocks and read the templates", async () => {
    await saveTemplate("Mine", [t("1")], null);
    const k = await createKey({ name: "Janus", access: "prepare" });
    const c = await connect(k.secret);
    expect((await call(c, "list_templates")).data.map((x: { name: string }) => x.name)).toContain("Mine");
    const { id } = (await call(c, "create_campaign", { name: "x" })).data;
    const r = await call(c, "update_campaign", { id, blocks: [{ type: "columns", columns: [[{ type: "text", text: "a" }], [{ type: "divider" }]] }] });
    expect(r.ok).toBe(true);
    await c.close();
  });
});
