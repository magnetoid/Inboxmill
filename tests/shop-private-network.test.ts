// Shop requests go to the address the owner typed in: never into the server's own network, unless the install says so.
import { gzipSync } from "node:zlib";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";
import { shopConnector } from "@/lib/shop/connectors";
import { shopFetch, ShopError, PLATFORMS } from "@/lib/shop/types";
import { startFake, type FakeReply, type FakeRequest } from "./helpers/fake-server";

const PRIVATE = /private network.*WEBHOOK_ALLOW_PRIVATE=1/;
const words = { refused: "refused", notShop: "not a shop" };
const ask = (url: string, init: Parameters<typeof shopFetch>[1] = {}) =>
  shopFetch(url, init, words).then((body) => ({ body }), (e: unknown) => ({ error: e instanceof ShopError ? e.message : `not a ShopError: ${String(e)}` }));

const stops: (() => Promise<void>)[] = [];
async function shop(handle: (r: FakeRequest) => FakeReply | undefined) {
  const s = await startFake(handle);
  stops.push(s.stop);
  return s;
}
/** Names lead where the test says. `localhost` and the rest are looked up as usual. */
function names(to: Record<string, string>) {
  const real = dns.lookup;
  vi.spyOn(dns, "lookup").mockImplementation(((host: string, opts: { all?: boolean }, cb: (...a: unknown[]) => void) => {
    if (!(host in to)) return real(host, opts as never, cb as never);
    const address = to[host]!;
    if (opts.all) cb(null, [{ address, family: 4 }]);
    else cb(null, address, 4);
  }) as never);
  syncBuiltinESMExports();
}
afterEach(async () => {
  vi.restoreAllMocks();
  syncBuiltinESMExports();
  vi.unstubAllEnvs();
  while (stops.length) await stops.pop()!();
});

describe("shop requests and private networks", () => {
  it("refuses an address inside the network, and says what to set", async () => {
    for (const url of ["https://10.0.0.5/x", "https://169.254.169.254/latest", "https://[fd00::1]/x", "https://192.168.1.9:8443/x"]) expect(await ask(url)).toEqual({ error: expect.stringMatching(PRIVATE) });
  });

  it("refuses a name that leads inside, at the connection itself", async () => {
    const inside = await shop(() => ({ body: { secret: 1 } }));
    names({ "shop.example.com": "127.0.0.1" });
    expect(await ask(`http://shop.example.com:${new URL(inside.url).port}/x`)).toEqual({ error: expect.stringMatching(PRIVATE) });
    expect(inside.requests).toHaveLength(0);
  });

  it("holds for every kind of shop, Shopify's token call included", async () => {
    names({ "shop.example.com": "10.0.0.5", "tea.myshopify.com": "10.0.0.5" });
    for (const p of PLATFORMS) {
      const url = p === "shopify" ? "https://tea.myshopify.com" : "https://shop.example.com";
      await expect(shopConnector(p).check({ url, key: p === "payload" ? "users" : "key", secret: "secret" }), p).rejects.toThrow(PRIVATE);
    }
  });

  it("allows it when the install says so", async () => {
    const inside = await shop(() => ({ body: { ok: 1 } }));
    names({ "shop.example.com": "127.0.0.1" });
    vi.stubEnv("WEBHOOK_ALLOW_PRIVATE", "1");
    expect(await ask(`http://shop.example.com:${new URL(inside.url).port}/x`)).toEqual({ body: { ok: 1 } });
  });

  it("this computer is for development only", async () => {
    const here = await shop(() => ({ body: { ok: 1 } }));
    const byName = here.url.replace("127.0.0.1", "localhost");
    expect(await ask(here.url)).toEqual({ body: { ok: 1 } });
    expect(await ask(byName)).toEqual({ body: { ok: 1 } });
    vi.stubEnv("NODE_ENV", "production");
    expect(await ask(here.url)).toEqual({ error: expect.stringMatching(PRIVATE) });
    expect(await ask(byName)).toEqual({ error: expect.stringMatching(PRIVATE) });
    vi.stubEnv("WEBHOOK_ALLOW_PRIVATE", "1");
    expect(await ask(here.url)).toEqual({ body: { ok: 1 } });
  });
});

describe("a shop's redirects", () => {
  it("are followed on the same address, with the keys", async () => {
    const s = await shop((r) => (r.path === "/a" ? { status: 301, headers: { location: "/b?x=1" } } : { body: { path: r.path, x: r.query.get("x"), auth: r.headers.authorization } }));
    expect(await ask(`${s.url}/a`, { headers: { authorization: "Basic abc" } })).toEqual({ body: { path: "/b", x: "1", auth: "Basic abc" } });
  });

  it("keep a POST and its body with 307 and 308", async () => {
    const s = await shop((r) => (r.path === "/a" ? { status: 308, headers: { location: "/b" } } : { body: { method: r.method, got: r.body } }));
    expect(await ask(`${s.url}/a`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"q":"čaj"}' })).toEqual({ body: { method: "POST", got: { q: "čaj" } } });
  });

  it("do not carry the sign-in to another address", async () => {
    let seen: IncomingHttpHeaders = {};
    const other = await shop((r) => ((seen = r.headers), { body: { ok: 1 } }));
    const s = await shop(() => ({ status: 302, headers: { location: `${other.url}/x` } }));
    expect(await ask(s.url, { headers: { authorization: "Basic abc" } })).toEqual({ body: { ok: 1 } });
    expect(seen.authorization).toBeUndefined();
  });

  it("cannot lead inside the network", async () => {
    for (const location of ["http://169.254.169.254/latest", "https://10.0.0.5/", "http://[::ffff:10.0.0.5]/"]) {
      const s = await shop(() => ({ status: 302, headers: { location } }));
      expect(await ask(s.url)).toEqual({ error: expect.stringMatching(PRIVATE) });
    }
  });

  it("end somewhere", async () => {
    const s = await shop(() => ({ status: 302, headers: { location: "/again" } }));
    expect(await ask(s.url)).toEqual({ error: "Could not reach the shop. Check the address." });
    expect(s.requests.length).toBeLessThan(25);
  });
});

describe("what shops answer reads as before", () => {
  it("each status has its words", async () => {
    const s = await shop((r) => ({ status: Number(r.path.slice(1)), body: { code: "taken" } }));
    expect(await ask(`${s.url}/401`)).toEqual({ error: "refused" });
    expect(await ask(`${s.url}/403`)).toEqual({ error: "refused" });
    expect(await ask(`${s.url}/404`)).toEqual({ error: "not a shop" });
    expect(await ask(`${s.url}/429`)).toEqual({ error: "The shop asked Inboxmill to slow down. It tries again by itself." });
    expect(await ask(`${s.url}/500`)).toEqual({ error: "The shop answered with an error (500)." });
    await expect(shopFetch(`${s.url}/400`, {}, words)).rejects.toMatchObject({ code: "taken" });
    expect(await ask(`${s.url}/204`)).toEqual({ error: "not a shop" });
    expect(await ask("http://127.0.0.1:1/x")).toEqual({ error: "Could not reach the shop. Check the address." });
    // A key with a line break cannot be sent.
    expect(await ask(`${s.url}/200`, { headers: { authorization: "a\nb" } })).toEqual({ error: "Could not reach the shop. Check the address." });
  });

  it("reads long and packed answers, and a page that is no JSON", async () => {
    const long = { items: Array.from({ length: 60_000 }, (_, i) => `Tea číslo ${i}`) };
    const server = createServer((req, res) => {
      if (req.url === "/page") return void res.end("<html>");
      res.writeHead(200, { "content-type": "application/json", "content-encoding": "gzip" });
      res.end(gzipSync(JSON.stringify(long)));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    stops.push(() => new Promise((r) => (server.close(() => r()), server.closeAllConnections())));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    expect(await ask(url)).toEqual({ body: long });
    expect(await ask(`${url}/page`)).toEqual({ error: "not a shop" });
  });

  it("the time limit covers the whole answer, also one that stops halfway", async () => {
    const server = createServer((req, res) => {
      if (req.url === "/silent") return;
      res.writeHead(200, { "content-type": "application/json" });
      res.write('{"items":[');
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    stops.push(() => new Promise((r) => (server.close(() => r()), server.closeAllConnections())));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const slow = { error: "The shop took too long to answer. Inboxmill tries again by itself." };
    expect(await ask(`${url}/silent`, { timeoutMs: 200 })).toEqual(slow);
    expect(await ask(`${url}/half`, { timeoutMs: 200 })).toEqual(slow);
  });
});
