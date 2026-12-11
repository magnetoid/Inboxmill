import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export const TWILIO_SID = "ACtest00000000000000000000000000";
export const TWILIO_TOKEN = "test-auth-token";

/** A stand-in for Twilio's message API. */
export async function startFakeTwilio(port = 0) {
  const state = { messages: [] as Record<string, string>[], fail: null as null | { status: number; code: number; message: string } };
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const json = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      const auth = Buffer.from((req.headers.authorization ?? "").replace(/^Basic /, ""), "base64").toString();
      if (auth !== `${TWILIO_SID}:${TWILIO_TOKEN}`) return json(401, { code: 20003, message: "Authenticate" });
      if (req.url !== `/2010-04-01/Accounts/${TWILIO_SID}/Messages.json` || req.method !== "POST") return json(404, { code: 20404, message: "Not found" });
      if (state.fail) return json(state.fail.status, { code: state.fail.code, message: state.fail.message });
      const body = Object.fromEntries(new URLSearchParams(raw));
      state.messages.push(body);
      json(201, { sid: `SM${String(state.messages.length).padStart(32, "0")}`, status: "queued" });
    });
  });
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
  return { state, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, stop: () => new Promise<void>((r) => server.close(() => r())) };
}
