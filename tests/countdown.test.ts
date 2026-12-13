// The countdown picture: what it shows, who may ask for one, and what each person's email counts down to.
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { imageSize } from "image-size";
import { GET } from "@/app/t/d/[token]/route";
import { drawCountdown, timeLeft } from "@/lib/countdown/draw";
import { countdownUrl, readCountdown } from "@/lib/countdown/link";
import { signToken } from "@/lib/crypto";
import { parseBlocks } from "@/lib/email/blocks";
import { blocksFor, describePersonal, isPersonal, sampleBlocks } from "@/lib/email/personal";
import { renderBlocks } from "@/lib/email/render";
import { productFinder } from "@/lib/shop/personal";
import { createCampaign, updateCampaign } from "@/lib/campaigns/service";
import { preflight } from "@/lib/campaigns/preflight";
import { stopBoss } from "@/lib/queue";
import { resetDb } from "./helpers/db";
import { makeContact } from "./helpers/factory";

/** Pictures in a GIF, how long each stays, and whether it starts again. */
function look(gif: Uint8Array) {
  const b = Buffer.from(gif);
  expect(b.subarray(0, 6).toString()).toBe("GIF89a");
  const delays: number[] = [];
  let at = 13 + (b[10] & 0x80 ? 3 * 2 ** ((b[10] & 7) + 1) : 0);
  let repeats = false;
  const skip = () => {
    while (b[at]) at += b[at] + 1;
    at++;
  };
  while (b[at] !== 0x3b) {
    if (b[at] === 0x21) {
      if (b[at + 1] === 0xf9) delays.push(b.readUInt16LE(at + 4));
      if (b[at + 1] === 0xff) repeats = true;
      at += 2;
      skip();
    } else if (b[at] === 0x2c) {
      at += 10 + (b[at + 9] & 0x80 ? 3 * 2 ** ((b[at + 9] & 7) + 1) : 0) + 1;
      skip();
    } else throw new Error(`Not a GIF at ${at}`);
  }
  return { pictures: delays.length, delays, repeats, ...imageSize(b) };
}
const colours = { background: "#ffffff", ink: "#16233c" };
const tokenOf = (url: string) => url.split("/t/d/")[1];
const ask = (token: string) => GET(new Request(`http://localhost/t/d/${token}`), { params: Promise.resolve({ token }) });
afterAll(stopBoss);

describe("the picture", () => {
  it("counts days, hours, minutes and seconds, and stops at nothing", () => {
    expect(timeLeft(((2 * 24 + 3) * 3600 + 4 * 60 + 5) * 1000)).toEqual(["02", "03", "04", "05"]);
    expect(timeLeft(123 * 86_400_000)).toEqual(["123", "00", "00", "00"]);
    expect(timeLeft(999)).toEqual(["00", "00", "00", "00"]);
    expect(timeLeft(-5)).toEqual(["00", "00", "00", "00"]);
  });
  it("moves for a minute, once, and stays small", () => {
    const g = drawCountdown({ left: 3 * 86_400_000, ...colours, locale: "en" });
    const seen = look(g);
    expect(seen).toMatchObject({ pictures: 60, repeats: false, width: 640, height: 160 });
    expect(new Set(seen.delays)).toEqual(new Set([100]));
    expect(g.length).toBeLessThan(120_000);
  });
  it("ends with zeros when time runs out on the way, and stands still after the end", () => {
    expect(look(drawCountdown({ left: 5_000, ...colours, locale: "sr" })).pictures).toBe(6);
    expect(look(drawCountdown({ left: -1, ...colours, locale: "de" })).pictures).toBe(1);
  });
  it("differs by time, words and colours", () => {
    const one = Buffer.from(drawCountdown({ left: 0, ...colours, locale: "en" })).toString("hex");
    for (const other of [{ left: 61_000 }, { locale: "de" as const }, { ink: "#ff0000" }]) expect(Buffer.from(drawCountdown({ left: 0, ...colours, locale: "en", ...other })).toString("hex")).not.toBe(one);
  });
});

describe("its address", () => {
  it("says when, in which colours and language, and nothing about the person", () => {
    const at = new Date("2027-01-02T10:00:00Z");
    const token = tokenOf(countdownUrl("https://mail.example", { at, ...colours, locale: "sr" }));
    expect(readCountdown(token)).toEqual({ at, ...colours, locale: "sr" });
  });
  it("is answered only when we made it, and never kept", async () => {
    const ok = await ask(tokenOf(countdownUrl("https://mail.example", { at: new Date(Date.now() + 3600_000), ...colours, locale: "en" })));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("image/gif");
    expect(ok.headers.get("cache-control")).toMatch(/no-store/);
    expect(look(new Uint8Array(await ok.arrayBuffer())).pictures).toBe(60);
    for (const bad of ["x", signToken({ k: "o", s: "1" }), signToken({ k: "d", s: "soon", l: "ffffff16233cen" }), signToken({ k: "d", s: "1", l: "red" })]) expect((await ask(bad)).status).toBe(404);
  });
});

describe("the block", () => {
  beforeEach(resetDb);
  const block = (x: object) => parseBlocks([{ id: "c", type: "countdown", ...x }]);
  const at = "2027-01-02T10:00:00.000Z";
  const render = (blocks: ReturnType<typeof parseBlocks>) => renderBlocks(blocks, { base: "https://mail.example", zone: "Europe/Belgrade", locale: "en" });
  const endOf = (html: string) => readCountdown(tokenOf(html.match(/src="([^"]*\/t\/d\/[^"]+)"/)![1]))!.at;

  it("needs an end", () => {
    expect(() => block({ ends: "date" })).toThrow();
    expect(() => block({ ends: "hours", hours: 0 })).toThrow();
    expect(block({ ends: "date", at })[0]).toMatchObject({ ends: "date", at });
    expect(block({ ends: "hours", hours: 48 })[0]).toMatchObject({ hours: 48 });
  });
  it("shows the same end to everyone, and says it in words where there are no pictures", async () => {
    const b = block({ ends: "date", at });
    expect(isPersonal(b)).toBe(false);
    const html = await render(b);
    expect(endOf(html)).toEqual(new Date(at));
    expect(html).toMatch(/alt="Ends 2 January 2027 at 11:00"|alt="Ends 2 January 2027,? 11:00"/);
  });
  it("gives each person their own hours, counted from their email", async () => {
    const b = block({ ends: "hours", hours: 48 });
    expect(isPersonal(b)).toBe(true);
    expect(describePersonal(b)).toEqual([expect.stringContaining("48 hours")]);
    const c = await makeContact({ email: "a@example.com" });
    const now = new Date("2026-12-01T08:00:00Z");
    const own = await blocksFor(b, { contactId: c.id, entryKey: "" }, productFinder(now), { now });
    expect(endOf(await render(own))).toEqual(new Date("2026-12-03T08:00:00Z"));
    expect(await render(await sampleBlocks(b, productFinder(now)))).toContain("/t/d/");
  });
  it("can end with the person's code, and is left out when there is none", async () => {
    const b = block({ ends: "coupon" });
    const c = await makeContact({ email: "a@example.com" });
    const who = { contactId: c.id, entryKey: "" };
    expect(endOf(await render(await blocksFor(b, who, productFinder(), { codeEnds: new Date(at) })))).toEqual(new Date(at));
    expect(await blocksFor(b, who, productFinder(), {})).toEqual([]);
  });
  it("that ended already is something to look at before sending", async () => {
    const c = await createCampaign("Sale");
    const found = async (x: string) => (await preflight(await updateCampaign(c.id, { subject: "Sale", blocks: block({ ends: "date", at: x }) }))).map((f) => f.id);
    expect(await found(new Date(Date.now() - 1000).toISOString())).toContain("countdown");
    expect(await found(new Date(Date.now() + 86_400_000).toISOString())).not.toContain("countdown");
  });
});
