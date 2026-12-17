// The visual builder: sizes, uneven columns, ready sections and designs, empty pictures, and where a new block goes.
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "./helpers/db";
import { parseBlocks, parsePageBlocks, type Block } from "@/lib/email/blocks";
import { SECTIONS, STARTERS } from "@/lib/email/designs";
import { renderBlocks } from "@/lib/email/render";
import { everyBlock, findBlock, insertBlocks, spotAfter } from "@/lib/email/tree";
import { createCampaign, updateCampaign } from "@/lib/campaigns/service";
import { preflight } from "@/lib/campaigns/preflight";
import { stopBoss } from "@/lib/queue";
import { blocksSaving, localBlocks, missing } from "@/app/(app)/campaigns/[id]/edit/blank";
import { makeT } from "@/lib/i18n/translate";

const h = (id: string, more: object = {}) => ({ id, type: "heading", text: `Words ${id}`, align: "left", ...more }) as Block;
const go = (more: object = {}) => ({ id: "b", type: "button", label: "Go", href: "https://a.example", ...more }) as Block;
const cols = (more: object = {}) => ({ id: "c", type: "columns", columns: [[h("x")], [h("y")]], ...more }) as Block;

afterAll(stopBoss);

describe("sizes", () => {
  const sizeOf = async (b: Block) => /<h1[^>]*font-size:(\d+)px/.exec(await renderBlocks(parseBlocks([b]), {}))?.[1];
  it("a heading is small, medium or large, and medium when nothing is said", async () => {
    expect([await sizeOf(h("1")), await sizeOf(h("1", { size: "s" })), await sizeOf(h("1", { size: "m" })), await sizeOf(h("1", { size: "l" }))]).toEqual(["26", "20", "26", "34"]);
  });
  it("a button has three sizes and can fill the width", async () => {
    const html = (more: object) => renderBlocks(parseBlocks([go(more)]), {});
    expect(await html({ size: "l" })).toContain("font-size:18px");
    expect(await html({ size: "s" })).toContain("font-size:14px");
    expect(await html({ wide: true })).toMatch(/<a[^>]*style="(?:[^"]*;)?width:100%/);
    expect(await html({})).not.toMatch(/<a[^>]*style="(?:[^"]*;)?width:100%/);
  });
  it("refuses a size it does not know", () => expect(() => parseBlocks([h("1", { size: "xl" })])).toThrow());
});

describe("uneven columns", () => {
  const widths = async (b: Block) => [...(await renderBlocks(parseBlocks([b]), {})).matchAll(/class="im-col"[^>]*style="[^"]*width:([\d.]+)%/g)].map((m) => m[1]);
  it("gives the chosen side two thirds", async () => {
    expect(await widths(cols())).toEqual(["50.00", "50.00"]);
    expect(await widths(cols({ wide: "left" }))).toEqual(["66.67", "33.33"]);
    expect(await widths(cols({ wide: "right" }))).toEqual(["33.33", "66.67"]);
  });
  it("headings side by side are the same size, also when one column is wider", async () => {
    const html = await renderBlocks(parseBlocks([cols({ wide: "left" })]), {});
    expect([...html.matchAll(/<h1[^>]*font-size:(\d+)px/g)].map((m) => m[1])).toEqual(["20", "20"]);
  });
  it("three columns stay equal", async () => expect(await widths(cols({ wide: "left", columns: [[h("x")], [h("y")], [h("z")]] }))).toEqual(["33.33", "33.33", "33.33"]));
});

describe("empty pictures", () => {
  const empty = { id: "p", type: "image", src: "", alt: "" } as Block;
  beforeEach(resetDb);
  it("can be saved, and are left out of the email", async () => {
    const html = await renderBlocks(parseBlocks([empty, h("1")]), {});
    expect(html).not.toContain("<img");
    expect(html).toContain("Words 1");
    expect(blocksSaving(empty)).toBeNull();
    expect(blocksSaving({ ...empty, href: "nowhere" } as Block)).toBeTruthy();
    expect(blocksSaving(cols({ columns: [[empty], []] }))).toBeNull();
    expect(missing(empty)).toBeTruthy();
    expect(() => parseBlocks([{ ...empty, src: "javascript:alert(1)" }])).toThrow();
  });
  it("the check before sending counts them and buttons that lead to example.com", async () => {
    const c = await createCampaign("x");
    const found = async (blocks: Block[]) => Object.fromEntries((await preflight(await updateCampaign(c.id, { subject: "Hi", blocks }))).map((f) => [f.id, f]));
    const bad = await found([empty, cols({ columns: [[empty], [go({ href: "https://example.com" })]] })]);
    expect(bad.empty).toEqual({ id: "empty", level: "look", n: 2 });
    expect(bad.placeholder).toEqual({ id: "placeholder", level: "look", n: 1 });
    // An empty picture is not also counted as one without a description.
    expect(bad.alt).toBeUndefined();
    const good = await found([h("1"), go()]);
    expect([good.empty, good.placeholder]).toEqual([undefined, undefined]);
  });
});

describe("designs and sections", () => {
  it("eight designs and five sections, each of them valid, with names of their own", () => {
    expect(STARTERS).toHaveLength(8);
    expect(SECTIONS).toHaveLength(5);
    for (const list of [STARTERS, SECTIONS]) {
      expect(new Set(list.map((x) => x.id)).size).toBe(list.length);
      expect(new Set(list.map((x) => x.name)).size).toBe(list.length);
      for (const x of list) expect(parseBlocks(x.blocks)).toEqual(x.blocks);
    }
  });
  it("sections stand on a landing page too", () => {
    for (const s of SECTIONS) expect(parsePageBlocks(s.blocks)).toHaveLength(s.blocks.length);
  });
  it("ids are not repeated inside one design", () => {
    for (const x of [...STARTERS, ...SECTIONS]) {
      const ids = everyBlock(x.blocks).map((b) => b.id);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });
  it("their words come in the owner's language, also inside columns", () => {
    const t = makeT("sr", { First: "Prvo" });
    expect(JSON.stringify(localBlocks(t, STARTERS.find((s) => s.id === "starter:two")!.blocks))).toContain("Prvo");
  });
});

describe("where a new block goes", () => {
  const list = [h("1"), cols(), h("2")];
  it("after the chosen one, in its own column, or at the end", () => {
    expect(spotAfter(list, "1", false)).toEqual({ place: "root", index: 1 });
    expect(spotAfter(list, "x", false)).toEqual({ place: "c:0", index: 1 });
    expect(spotAfter(list, null, false)).toEqual({ place: "root", index: 3 });
    expect(spotAfter(list, "gone", false)).toEqual({ place: "root", index: 3 });
  });
  it("what cannot stand in a column goes after the columns", () => expect(spotAfter(list, "x", true)).toEqual({ place: "root", index: 2 }));
  it("several at once keep their order, and all or nothing goes in", () => {
    expect(insertBlocks(list, [h("a"), h("b")], "root", 1).map((b) => b.id)).toEqual(["1", "a", "b", "c", "2"]);
    expect(findBlock(insertBlocks(list, [h("a"), h("b")], "c:1", 0), "b")).toMatchObject({ place: "c:1", index: 1 });
    expect(insertBlocks(list, [h("a"), cols({ id: "d" })], "c:0", 0)).toBe(list);
  });
});
