import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { GET, POST } from "@/app/api/mcp/route";

export const MCP_URL = "http://localhost:3999/api/mcp";

/** Calls the route handler directly, the way a web request would reach it. */
export const routeFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const req = input instanceof Request ? input : new Request(input, init);
  return req.method === "POST" ? POST(req) : GET();
};

/** A real MCP client talking to the endpoint with this key. */
export async function connect(secret: string): Promise<Client> {
  const client = new Client({ name: "test-agent", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(MCP_URL), { fetch: routeFetch, requestInit: { headers: { Authorization: `Bearer ${secret}` } } }));
  return client;
}

/** Calls a tool. `data` is the parsed result when it worked; `text` is the raw text either way. */
export async function call(client: Client, name: string, args: object = {}): Promise<{ ok: boolean; data: any; text: string }> {
  try {
    const res = (await client.callTool({ name, arguments: args as Record<string, unknown> })) as { isError?: boolean; content: { type: string; text?: string }[] };
    const text = res.content.map((c) => c.text ?? "").join("");
    let data: unknown = null;
    if (!res.isError) {
      try {
        data = JSON.parse(text);
      } catch {}
    }
    return { ok: !res.isError, data, text };
  } catch (e) {
    return { ok: false, data: null, text: e instanceof Error ? e.message : String(e) };
  }
}

/** One raw request, for checking what a stranger gets. */
export function rawPost(headers: Record<string, string> = {}) {
  return POST(
    new Request(MCP_URL, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    }),
  );
}
