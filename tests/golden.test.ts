import { describe, expect, it } from "vitest";
import { renderBlocks } from "@/lib/email/render";
import type { Block } from "@/lib/email/blocks";

// Emails written before the visual editor must keep looking exactly as they did.
const old = [
  { id: "1", type: "heading", text: "Winter teas", align: "center" },
  { id: "2", type: "heading", text: "Left", align: "left" },
  { id: "3", type: "text", text: "Hi {{first_name|there}},\nsecond line with [a link](https://shop.example.com/a?x=1&y=2).\n\nNext <b>paragraph</b> & more." },
  { id: "4", type: "image", src: "https://img.example.com/x.png", alt: "Tin", href: "https://shop.example.com/tin" },
  { id: "5", type: "image", src: "https://img.example.com/y.png", alt: "" },
  { id: "6", type: "button", label: "Shop now", href: "https://shop.example.com/" },
  { id: "7", type: "divider" },
  { id: "8", type: "spacer", size: "s" },
  { id: "9", type: "spacer", size: "l" },
] as Block[];

describe("emails made before the visual editor", () => {
  it("render exactly as before", async () => {
    await expect(await renderBlocks(old, { previewText: "New teas" })).toMatchFileSnapshot("./golden/blocks.html");
    await expect(await renderBlocks(old.slice(2, 3), {})).toMatchFileSnapshot("./golden/text.html");
  });
  it("columns, headings and buttons without a size look as they did before sizes came", async () => {
    const leaf = (n: string) => [{ id: `h${n}`, type: "heading", text: "Two", align: "left" }, { id: `b${n}`, type: "button", label: "See it", href: "https://shop.example.com/" }, { id: `i${n}`, type: "image", src: "https://img.example.com/x.png", alt: "Tin", width: 50 }];
    const list = [{ id: "c2", type: "columns", columns: [leaf("1"), leaf("2")] }, { id: "c3", type: "columns", columns: [leaf("3"), leaf("4"), []] }, { id: "s", type: "button", label: "Styled", href: "https://shop.example.com/", style: { align: "left", background: "#112233", color: "#ffeedd" } }] as Block[];
    await expect(await renderBlocks(list, {})).toMatchFileSnapshot("./golden/columns.html");
  });
});
