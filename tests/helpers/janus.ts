import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export type StandInReply = { status?: number; message?: string; chunks?: string[]; done?: boolean };

/** A stand-in for Janus's /v1/chat/completions. It never talks to a real Janus. */
export async function standInJanus() {
  const script: StandInReply[] = [];
  const requests: { headers: Record<string, unknown>; body: any }[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      requests.push({ headers: req.headers, body: JSON.parse(raw || "{}") });
      const out = script.shift() ?? {};
      if (out.status && out.status !== 200) {
        res.writeHead(out.status, { "content-type": "application/json" });
        return res.end(JSON.stringify({ error: { message: out.message ?? "scripted failure" } }));
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`event: janus.tool.progress\ndata: {"tool":"get_overview","label":"Looking at the overview"}\n\n`);
      for (const text of out.chunks ?? ["You have ", "1 contact."]) res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text } }] })}\n\n`);
      if (out.done !== false) res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, script, requests, close: () => new Promise<void>((r) => server.close(() => r())) };
}
