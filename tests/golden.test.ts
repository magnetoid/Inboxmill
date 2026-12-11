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
});
