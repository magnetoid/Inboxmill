// Draws the digits and words of the countdown picture once, in a browser, and writes lib/countdown/glyphs.ts.
// Run again only to change the letters, their size or a language: E2E_CHROMIUM=<browser> pnpm exec tsx scripts/make-countdown-glyphs.ts
// The letters are Hanken Grotesk, under the SIL Open Font License.
import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { chromium } from "@playwright/test";

const DIGIT = 84;
const WORD = 23;
const WORDS: Record<string, [string, string, string, string]> = {
  en: ["Days", "Hours", "Minutes", "Seconds"],
  sr: ["Dana", "Sati", "Minuta", "Sekundi"],
  de: ["Tage", "Stunden", "Minuten", "Sekunden"],
};

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.E2E_CHROMIUM || undefined });
  const page = await browser.newPage();
  await page.setContent('<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Hanken+Grotesk:wght@500;700&display=block"><p style="font:700 20px Hanken Grotesk">0</p><p style="font:500 20px Hanken Grotesk">a</p>');
  const wanted = [...Array.from({ length: 10 }, (_, i) => ({ key: String(i), text: String(i), font: `700 ${DIGIT}px "Hanken Grotesk"` })), ...Object.entries(WORDS).flatMap(([l, w]) => w.map((text, i) => ({ key: `${l}${i}`, text, font: `500 ${WORD}px "Hanken Grotesk"` })))];
  const drawn = await page.evaluate(async (list) => {
    await document.fonts.ready;
    if (!list.every((g) => document.fonts.check(g.font))) throw new Error("The font did not load.");
    const c = document.createElement("canvas");
    c.width = 400;
    c.height = 160;
    const x = c.getContext("2d", { willReadFrequently: true })!;
    return list.map((g) => {
      x.clearRect(0, 0, 400, 160);
      x.font = g.font;
      x.textBaseline = "alphabetic";
      x.fillText(g.text, 10, 110);
      const d = x.getImageData(0, 0, 400, 160).data;
      const rows: number[][] = [];
      for (let r = 0; r < 160; r++) rows.push(Array.from({ length: 400 }, (_, i) => Math.round((d[(r * 400 + i) * 4 + 3] / 255) * 7)));
      const used = rows.flatMap((row, r) => row.flatMap((v, i) => (v ? [[r, i]] : [])));
      const left = Math.min(...used.map((u) => u[1]));
      const right = Math.max(...used.map((u) => u[1]));
      return { key: g.key, width: right - left + 1, advance: Math.ceil(x.measureText(g.text).width), left: left - 10, rows: rows.map((row) => row.slice(left, right + 1)), top: Math.min(...used.map((u) => u[0])), bottom: Math.max(...used.map((u) => u[0])) };
    });
  }, wanted);
  await browser.close();
  const pack = (list: typeof drawn) => {
    const top = Math.min(...list.map((g) => g.top));
    const bottom = Math.max(...list.map((g) => g.bottom));
    return list.map((g) => ({ ...g, height: bottom - top + 1, rows: g.rows.slice(top, bottom + 1) }));
  };
  const all = [...pack(drawn.slice(0, 10)), ...pack(drawn.slice(10))];
  const meta = Object.fromEntries(all.map((g) => [g.key, [g.width, g.height, g.left, g.advance]]));
  const bytes = deflateSync(Buffer.from(all.flatMap((g) => g.rows.flat())), { level: 9 }).toString("base64");
  writeFileSync(
    new URL("../lib/countdown/glyphs.ts", import.meta.url),
    `// Made by scripts/make-countdown-glyphs.ts. Hanken Grotesk, under the SIL Open Font License.\n/** Digits, and the four words in each language ("en0" is "Days"): width, height, space before, full width. In the order their pixels come in DATA. */\nexport const SHAPES: Record<string, [number, number, number, number]> = ${JSON.stringify(meta)};\n/** One byte a pixel, 0 (nothing) to 7 (full), packed. */\nexport const DATA =\n  ${JSON.stringify(bytes)};\n`,
  );
  console.log(Object.keys(meta).length, "shapes,", bytes.length, "characters", JSON.stringify(meta));
}
void main();
