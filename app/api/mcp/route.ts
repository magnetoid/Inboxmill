import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { verifyKey } from "@/lib/mcp/keys";
import { allow } from "@/lib/mcp/rate-limit";
import { buildServer } from "@/lib/mcp/server";

const MAX_BODY_BYTES = 2_000_000;
const json = (status: number, body: object, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/**
 * The door for AI agents (MCP, streamable HTTP, no sessions). Every request carries an access key
 * made in Settings; each request gets its own server, limited to what that key may do.
 */
export async function POST(req: Request): Promise<Response> {
  const bearer = /^Bearer ([^\s]+)$/.exec(req.headers.get("authorization") ?? "");
  const key = await verifyKey(bearer?.[1]);
  // The same answer for a missing, wrong and revoked key: a stranger learns nothing.
  if (!key) return json(401, { error: "Unauthorized" }, { "www-authenticate": "Bearer" });
  if (!allow(key.id)) return json(429, { error: "Too many requests. Wait a minute." }, { "retry-after": "60" });
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return json(413, { error: "That request is too large." });
  const raw = await req.text();
  if (raw.length > MAX_BODY_BYTES) return json(413, { error: "That request is too large." });
  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(raw);
  } catch {
    return json(400, { error: "The request body is not JSON." });
  }
  // One message per request, so the rate limit above counts every tool call.
  if (Array.isArray(parsedBody)) return json(400, { error: "Send one message per request." });

  const server = buildServer(key);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(new Request(req.url, { method: "POST", headers: req.headers, body: raw }), { parsedBody });
}

/** No server-to-agent stream: agents ask, Inboxmill answers. */
export async function GET(): Promise<Response> {
  return json(405, { error: "Use POST." }, { allow: "POST" });
}
