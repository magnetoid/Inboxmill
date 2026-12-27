// Moving a block without a mouse, the buttons over a chosen block, and what the send step says when it cannot send.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Block } from "@/lib/email/blocks";
import { NO_BRAND, resolveTheme } from "@/lib/email/theme";
import { BuilderProvider } from "@/app/(app)/campaigns/[id]/edit/builder";
import { Canvas } from "@/app/(app)/campaigns/[id]/edit/canvas";
import { fitBeside } from "@/app/(app)/campaigns/[id]/edit/rich-text";
import { SendNotice, whyNot, type SendInfo } from "@/app/(app)/campaigns/[id]/edit/send-notice";
import { SidePanel } from "@/app/(app)/campaigns/[id]/edit/side-panel";
import { stepOf } from "@/app/(app)/campaigns/[id]/edit/step";

const h = (id: string): Block => ({ id, type: "heading", text: id, align: "left" });
const cols = (id: string, ...c: string[][]): Block => ({ id, type: "columns", columns: c.map((x) => x.map((i) => h(i) as never)) });
const ids = (bs: Block[]): unknown[] => bs.map((b) => (b.type === "columns" ? { [b.id]: b.columns.map((c) => c.map((x) => x.id)) } : b.id));
const step = (bs: Block[], id: string, by: -1 | 1) => {
  const s = stepOf(bs, id, by);
  return s && [s.way, ...ids(s.blocks)];
};

describe("one step up or down", () => {
  const list = [h("a"), cols("c", ["x"], ["y", "z"]), h("b")];
  it("goes past a neighbour in the same place, and stops at the ends of the email", () => {
    expect(step([h("a"), h("b")], "a", 1)).toEqual(["past", "b", "a"]);
    expect(step([h("a"), h("b")], "b", -1)).toEqual(["past", "b", "a"]);
    expect(step(list, "z", -1)).toEqual(["past", "a", { c: [["x"], ["z", "y"]] }, "b"]);
    expect(step(list, "a", -1)).toBeNull();
    expect(step(list, "b", 1)).toBeNull();
    expect(step(list, "gone", 1)).toBeNull();
  });
  it("goes into the nearest column of the columns beside it", () => {
    expect(step(list, "a", 1)).toEqual(["in", { c: [["a", "x"], ["y", "z"]] }, "b"]);
    expect(step(list, "b", -1)).toEqual(["in", "a", { c: [["x"], ["y", "z", "b"]] }]);
    expect(step([h("a"), cols("c", [], [])], "a", 1)).toEqual(["in", { c: [["a"], []] }]);
  });
  it("goes on to the next column, also an empty one, and out of the last", () => {
    expect(step(list, "x", 1)).toEqual(["over", "a", { c: [[], ["x", "y", "z"]] }, "b"]);
    expect(step(list, "y", -1)).toEqual(["over", "a", { c: [["x", "y"], ["z"]] }, "b"]);
    expect(step([cols("c", ["x"], [], ["y"])], "x", 1)).toEqual(["over", { c: [[], ["x"], ["y"]] }]);
    expect(step(list, "z", 1)).toEqual(["out", "a", { c: [["x"], ["y"]] }, "z", "b"]);
    expect(step(list, "x", -1)).toEqual(["out", "a", "x", { c: [[], ["y", "z"]] }, "b"]);
    expect(step([cols("c", ["x"], [])], "x", -1)).toEqual(["out", "x", { c: [[], []] }]);
  });
  it("columns go past other columns, never into them", () => {
    const two = [cols("c", ["x"], []), cols("d", ["y"], [])];
    expect(step(two, "c", 1)).toEqual(["past", { d: [["y"], []] }, { c: [["x"], []] }]);
    expect(step(two, "d", -1)).toEqual(["past", { d: [["y"], []] }, { c: [["x"], []] }]);
  });
  it("goes by a column that is full", () => {
    const full = Array.from({ length: 20 }, (_, i) => `f${i}`);
    expect(step([h("a"), cols("c", full, ["y"])], "a", 1)).toEqual(["in", { c: [full, ["a", "y"]] }]);
    expect(step([h("a"), cols("c", full, full.map((x) => `${x}b`))], "a", 1)?.[0]).toBe("past");
    expect(step([cols("c", ["x"], full)], "x", 1)).toEqual(["out", { c: [[], full] }, "x"]);
  });
  it("walks the whole email and the same way back, losing nothing", () => {
    const walk = (from: Block[], id: string, by: -1 | 1) => {
      const seen = [JSON.stringify(ids(from))];
      for (let now = stepOf(from, id, by); now; now = stepOf(now.blocks, id, by)) seen.push(JSON.stringify(ids(now.blocks)));
      return { seen, end: seen.at(-1)! };
    };
    const down = walk(list, "a", 1);
    expect(down.seen).toHaveLength(8);
    const last = [cols("c", ["x"], ["y", "z"]), h("b"), h("a")];
    expect(down.end).toBe(JSON.stringify(ids(last)));
    expect(walk(last, "a", -1).seen).toEqual([...down.seen].reverse());
  });
});

describe("the two rows of buttons over a text", () => {
  // Widths on screen: four and six buttons of 28 px for a mouse, of 36 px for a finger, each with 6 px around them.
  const mouse = [118, 174] as const;
  const finger = [150, 222] as const;
  it("stand beside each other only when the block is wide enough on the screen", () => {
    expect(fitBeside(552, ...mouse)).toBe(true);
    // The wide side of two uneven columns on a computer, as before.
    expect(fitBeside(344, ...mouse)).toBe(true);
    // Two equal columns, a phone, and the wide side of two columns on a phone.
    for (const width of [252, 276, 168]) expect(fitBeside(width, ...mouse)).toBe(false);
    for (const width of [252, 276, 344, 168]) expect(fitBeside(width, ...finger)).toBe(false);
    // The gap counts: they never touch.
    expect(fitBeside(299, ...mouse)).toBe(false);
    expect(fitBeside(300, ...mouse)).toBe(true);
  });
});

describe("the editor drawn with a chosen block", () => {
  const draw = (blocks: Block[], selected: string | null) =>
    renderToStaticMarkup(
      createElement(BuilderProvider, { blocks, selected, theme: resolveTheme(null), brand: NO_BRAND, shop: false, onSelect: () => {}, onChange: () => {}, children: [createElement(Canvas, { key: "c" }), createElement(SidePanel, { key: "p", block: "The settings", look: null })] }),
    );
  const arrows = (html: string) => [...html.matchAll(/data-step="(?:up|down)" aria-label="([^"]*)"[^>]*?( disabled="")?(?=[ >])[^>]*>/g)].map((x) => (x[0].includes("disabled=\"\"") ? `(${x[1]})` : x[1]));
  const list = [h("a"), cols("c", ["x"], ["y", "z"]), h("b")];
  it("the arrows say where the block goes", () => {
    expect(arrows(draw(list, "a"))).toEqual(["(Move up)", "Move into the columns below"]);
    expect(arrows(draw(list, "x"))).toEqual(["Move out, above the columns", "Move to the next column"]);
    expect(arrows(draw(list, "y"))).toEqual(["Move to the previous column", "Move down"]);
    expect(arrows(draw(list, "z"))).toEqual(["Move up", "Move out, below the columns"]);
    expect(arrows(draw(list, "b"))).toEqual(["Move into the columns above", "(Move down)"]);
  });
  it("offers its settings on a narrow screen only, and right after the block's own buttons", () => {
    const html = draw(list, "x");
    expect(html.match(/data-edit-bar/g)).toHaveLength(1);
    expect(html).toMatch(/data-edit-bar="true" class="[^"]*\blg:hidden\b/);
    expect(html.indexOf("data-edit-bar")).toBeGreaterThan(html.indexOf('data-block-id="x"'));
    expect(html.indexOf("data-edit-bar")).toBeLessThan(html.indexOf('data-block-id="y"'));
    expect(draw(list, null)).not.toContain("data-edit-bar");
    // Until it is asked for, the panel is where it always was.
    expect(html).toContain('<div data-builder="true" class="rounded-2xl border border-line bg-surface ">');
  });
});

describe("why a campaign cannot be sent yet", () => {
  const ready: SendInfo = { recipients: 0, from: "Shop <shop@example.com>", address: true, subscribed: 3 };
  const say = (info: SendInfo, n: number, onAudience: (() => void) | null = () => {}, problem: string | null = null) => renderToStaticMarkup(createElement(SendNotice, { why: whyNot(info, n, problem), problem, error: null, onAudience }));
  it("tells an empty list from a choice that fits nobody", () => {
    const empty = say({ ...ready, subscribed: 0 }, 0);
    expect(empty).toContain("You have no subscribers yet.");
    expect(empty).toContain('href="/audience/import"');
    expect(empty).toContain('href="/forms"');
    expect(empty).not.toContain("Nobody matches");
    const nobody = say(ready, 0);
    expect(nobody).toContain("Nobody matches. Choose who gets this campaign.");
    expect(nobody).toMatch(/<button[^>]*>Change who gets it<\/button>/);
    expect(nobody).not.toContain("/audience/import");
    // A text goes to people who agreed to it, which is another list. A second round goes to those who did not open the first: there is nothing to choose.
    expect(say({ ...ready, text: true, subscribed: undefined }, 0)).toContain("Nobody matches");
    expect(say(ready, 0, null)).not.toContain("<button");
  });
  it("leads to the place where a mail provider is connected, and says that first", () => {
    const html = say({ ...ready, from: null, subscribed: 0 }, 0);
    expect(html).toMatch(/<a[^>]*href="\/settings#mail"[^>]*>Connect a mail provider in Settings first\.<\/a>/);
    expect(html).not.toContain("no subscribers");
    expect(say({ ...ready, from: null, text: true }, 0)).toContain("Connect Twilio with a sender number in Settings first.");
    expect(say({ ...ready, address: false }, 5)).toContain('href="/settings#brand"');
  });
  it("is quiet when all is well, and otherwise says what is wrong with the content", () => {
    expect(say(ready, 5)).toBe("");
    expect(say(ready, 5, null, "Add a subject first.")).toContain("Add a subject first.");
  });
});
