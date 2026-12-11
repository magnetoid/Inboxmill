import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { campaigns, media } from "@/db/schema";
import { deleteMedia, getMediaList, listMedia, mediaUrl, saveUpload, sniff } from "@/lib/media/service";
import { pathOf, TooLarge, writeFile } from "@/lib/media/storage";
import { GET } from "@/app/m/[id]/[name]/route";
import { POST } from "@/app/api/media/route";
import { resetDb } from "./helpers/db";

const session = vi.hoisted(() => ({ on: true, role: "editor" }));
vi.mock("@/lib/session", () => ({
  userForRoute: async (_req: Request, p: string) =>
    !session.on
      ? Response.json({ error: "Sign in again." }, { status: 401 })
      : p === "edit" && session.role === "viewer"
        ? Response.json({ error: "Your role cannot do this." }, { status: 403 })
        : { id: "1", email: "e@example.com", name: "E", role: session.role },
}));

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(100, 7)]);
const stream = (b: Buffer) => new Response(new Uint8Array(b)).body!;
const up = (b: Buffer, type = "image/png", filename = "My tea: photo.PNG") => saveUpload({ filename, type, body: stream(b) });

describe("media", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), "inboxmill-media-"));
    process.env.MEDIA_DIR = dir;
  });
  afterAll(() => {
    delete process.env.MEDIA_DIR;
    rmSync(dir, { recursive: true });
  });
  beforeEach(async () => {
    await resetDb();
    for (const f of readdirSync(dir)) rmSync(path.join(dir, f));
    session.on = true;
  });
  const saved = async (b = PNG, type = "image/png") => {
    const r = await up(b, type);
    if (!r.ok) throw new Error(r.error);
    return r.media;
  };
  const get = (id: string, headers = {}) => GET(new Request("http://localhost:3999/m/x/y", { headers }), { params: Promise.resolve({ id, name: "y" }) });

  it("keeps a picture with its size and serves it to anyone", async () => {
    const m = await saved();
    expect(m).toMatchObject({ kind: "image", mime: "image/png", width: 1, height: 1, size: PNG.length, filename: "My-tea-photo.png" });
    expect(mediaUrl(m, "http://localhost:3999")).toBe(`http://localhost:3999/m/${m.id}/My-tea-photo.png`);
    const res = await get(m.id);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await res.arrayBuffer())).toEqual(PNG);
    expect((await get("not-an-id")).status).toBe(404);
  });
  it("serves a video in pieces", async () => {
    const m = await saved(MP4, "video/mp4");
    const part = await get(m.id, { range: "bytes=4-7" });
    expect([part.status, part.headers.get("content-range"), await part.text()]).toEqual([206, `bytes 4-7/${MP4.length}`, "ftyp"]);
    expect((await get(m.id, { range: "bytes=-10" })).headers.get("content-length")).toBe("10");
    expect((await get(m.id, { range: "bytes=9999-" })).status).toBe(416);
  });
  it("refuses what is not what it says it is, and leaves nothing behind", async () => {
    expect(await up(Buffer.from("<script>alert(1)</script>"))).toMatchObject({ ok: false });
    expect(await up(Buffer.from("<svg/>"), "image/svg+xml")).toMatchObject({ ok: false });
    expect(await up(MP4, "image/png")).toMatchObject({ ok: false });
    expect(await up(PNG, "image/jpeg")).toMatchObject({ ok: false });
    expect(await up(PNG.subarray(0, 10))).toMatchObject({ ok: false });
    await expect(writeFile("a.png", stream(PNG), 10)).rejects.toThrow(TooLarge);
    expect(readdirSync(dir)).toEqual([]);
    expect(await db.select().from(media)).toEqual([]);
    expect(sniff(Buffer.alloc(0))).toBeNull();
  });
  it("never reaches outside its folder", () => {
    for (const k of ["../x.png", "a/b.png", "/etc/passwd", "..", "tea-shop/../x.png", "tea-shop/a/b.png"]) expect(() => pathOf(k)).toThrow();
    // A workspace's files sit in a folder named after it.
    expect(pathOf("tea-shop/x.png")).toMatch(/\/tea-shop\/x\.png$/);
  });
  it("finds files by name and keeps the order asked for", async () => {
    const [a, b] = [await saved(), await saved(MP4, "video/mp4")];
    expect((await listMedia({ kind: "video" })).map((m) => m.id)).toEqual([b.id]);
    expect(await listMedia({ query: "100%" })).toEqual([]);
    expect((await getMediaList([b.id, a.id])).map((m) => m.id)).toEqual([b.id, a.id]);
  });
  it("does not delete a file an email shows", async () => {
    const m = await saved();
    const [c] = await db.insert(campaigns).values({ name: "Winter", blocks: [{ type: "image", src: mediaUrl(m, "http://localhost:3999") }] }).returning();
    expect(await deleteMedia(m.id)).toMatchObject({ ok: false, error: expect.stringContaining("Winter") });
    await db.delete(campaigns);
    expect(c.id).toBeTruthy();
    expect(await deleteMedia(m.id)).toEqual({ ok: true });
    expect(readdirSync(dir)).toEqual([]);
    expect((await get(m.id)).status).toBe(404);
  });
  it("takes uploads from signed-in people who may edit, on this site only", async () => {
    const post = (headers = {}) => POST(new Request("http://localhost:3999/api/media?name=a.png", { method: "POST", body: new Uint8Array(PNG), headers: { "content-type": "image/png", ...headers } }));
    expect((await post({ origin: "https://evil.example.com" })).status).toBe(403);
    expect((await post({ origin: "http://localhost:3999" })).status).toBe(200);
    session.role = "viewer";
    expect((await post({ origin: "http://localhost:3999" })).status).toBe(403);
    session.role = "editor";
    session.on = false;
    expect((await post()).status).toBe(401);
    expect(await db.select().from(media)).toHaveLength(1);
  });
});
