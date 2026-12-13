// The countdown as an animated picture: a minute of it, one picture a second, played once. Drawn when an email is opened.
import { inflateSync } from "node:zlib";
import { GIFEncoder } from "gifenc";
import type { Locale } from "@/lib/i18n/locales";
import { DATA, SHAPES } from "./glyphs";

// Twice the size it is shown at, so it is sharp on a phone.
export const WIDTH = 640;
export const HEIGHT = 160;
const GAP = 12;
const BOX = (WIDTH - 3 * GAP) / 4;
const CORNER = 14;
const DIGIT_TOP = 26;
const WORD_TOP = 112;
const MOST = 60;
/** Colours in the palette after the background: from the box to full ink. */
const STEPS = 8;
const DIGIT_ROWS = 64;

type Shape = { width: number; height: number; left: number; full: number; pixels: Uint8Array };
let shapes: Map<string, Shape> | null = null;
function shape(key: string): Shape {
  if (!shapes) {
    const all = inflateSync(Buffer.from(DATA, "base64"));
    shapes = new Map();
    let at = 0;
    for (const [k, [width, height, left, full]] of Object.entries(SHAPES)) {
      shapes.set(k, { width, height, left, full, pixels: all.subarray(at, at + width * height) });
      at += width * height;
    }
  }
  return shapes.get(key)!;
}

/** Days, hours, minutes and seconds. Nothing is below zero. */
export function timeLeft(ms: number): [string, string, string, string] {
  const s = Math.max(0, Math.floor(ms / 1000));
  const two = (n: number) => String(n).padStart(2, "0");
  return [two(Math.min(999, Math.floor(s / 86_400))), two(Math.floor(s / 3600) % 24), two(Math.floor(s / 60) % 60), two(s % 60)];
}

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const mix = (a: number[], b: number[], part: number) => a.map((v, i) => Math.round(v + (b[i] - v) * part));

/** Puts text in the middle of its box. `most` is how dark it gets, of 7. */
function write(to: Uint8Array, text: string[], middle: number, top: number, most: number) {
  const parts = text.map(shape);
  let x = Math.round(middle - parts.reduce((n, p) => n + p.full, 0) / 2);
  for (const p of parts) {
    for (let r = 0; r < p.height; r++)
      for (let c = 0; c < p.width; c++) {
        const v = p.pixels[r * p.width + c];
        if (v) to[(top + r) * WIDTH + x + p.left + c] = 1 + Math.round((v * most) / 7);
      }
    x += p.full;
  }
}

const outside = (x: number, y: number) => {
  const dx = Math.max(CORNER - x, x - (BOX - 1 - CORNER), 0);
  const dy = Math.max(CORNER - y, y - (HEIGHT - 1 - CORNER), 0);
  return dx * dx + dy * dy > CORNER * CORNER;
};

const middleOf = (box: number) => box * (BOX + GAP) + BOX / 2;

/** `left`: milliseconds until the end, counted from now. Colours as #rrggbb. */
export function drawCountdown({ left, background, ink, locale }: { left: number; background: string; ink: string; locale: Locale }): Uint8Array<ArrayBuffer> {
  const [back, front] = [rgb(background), rgb(ink)];
  const box = mix(back, front, 0.07);
  const palette = [back, ...Array.from({ length: STEPS }, (_, i) => mix(box, front, i / (STEPS - 1)))];
  while (palette.length < 16) palette.push(back);

  const empty = new Uint8Array(WIDTH * HEIGHT);
  for (let i = 0; i < 4; i++) {
    for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < BOX; x++) if (!outside(x, y)) empty[y * WIDTH + i * (BOX + GAP) + x] = 1;
    write(empty, [`${locale}${i}`], middleOf(i), WORD_TOP, 5);
  }

  const gif = GIFEncoder();
  const count = Math.min(MOST, Math.max(0, Math.floor(left / 1000)) + 1);
  let last: string[] = [];
  for (let i = 0; i < count; i++) {
    const now = timeLeft(left - i * 1000);
    // Only the digits from the first box that changed are written again: mostly the seconds.
    const first = i ? now.findIndex((n, k) => n !== last[k]) : 0;
    const page = Uint8Array.from(empty);
    for (let k = first; k < 4; k++) write(page, [...now[k]], middleOf(k), DIGIT_TOP, 7);
    const [x, y, width, height] = i ? [first * (BOX + GAP), DIGIT_TOP, WIDTH - first * (BOX + GAP), DIGIT_ROWS] : [0, 0, WIDTH, HEIGHT];
    const part = i ? new Uint8Array(width * height) : page;
    if (i) for (let r = 0; r < height; r++) part.set(page.subarray((y + r) * WIDTH + x, (y + r + 1) * WIDTH), r * width);
    const from = gif.bytesView().length;
    gif.writeFrame(part, width, height, { ...(i ? {} : { palette }), delay: 1000, repeat: -1, dispose: 1, colorDepth: 4 });
    // The library always puts a picture in the top left corner. Its place comes after the 8 bytes of timing and one that starts the picture.
    if (i) {
      const bytes = gif.bytesView();
      new DataView(bytes.buffer, bytes.byteOffset).setUint16(from + 9, x, true);
      new DataView(bytes.buffer, bytes.byteOffset).setUint16(from + 11, y, true);
    }
    last = now;
  }
  gif.finish();
  return gif.bytes();
}
