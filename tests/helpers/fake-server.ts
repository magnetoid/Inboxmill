import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";

export type FakeRequest = { method: string; path: string; query: URLSearchParams; headers: IncomingHttpHeaders; raw: Buffer; body: any };
export type FakeReply = { status?: number; body?: unknown; headers?: Record<string, string> };

/** A stand-in for an outside JSON service on this machine. `handle` answers each request; anything it leaves out gets 404. */
export async function startFake(handle: (req: FakeRequest) => FakeReply | undefined | Promise<FakeReply | undefined>, port = 0) {
  const requests: FakeRequest[] = [];
  const server = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on("data", (c) => parts.push(c));
    req.on("end", () => {
      const u = new URL(req.url ?? "/", "http://x");
      const raw = Buffer.concat(parts);
      let body: unknown = null;
      try {
        body = JSON.parse(raw.toString());
      } catch {}
      const r: FakeRequest = { method: req.method ?? "GET", path: u.pathname, query: u.searchParams, headers: req.headers, raw, body };
      requests.push(r);
      void Promise.resolve(handle(r)).then((given) => {
        const out = given ?? { status: 404, body: { error: "Not found" } };
        res.writeHead(out.status ?? 200, { "content-type": "application/json", ...out.headers });
        res.end(out.body === undefined ? "" : typeof out.body === "string" ? out.body : JSON.stringify(out.body));
      });
    });
  });
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
  return { requests, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, stop: () => new Promise<void>((r) => (server.close(() => r()), server.closeAllConnections())) };
}
