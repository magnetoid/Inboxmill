import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AgentKey } from "./keys";
import { register } from "./tool";
import { prepareTools } from "./tools-prepare";
import { readTools } from "./tools-read";
import { buildTools } from "./tools-build";

/** An MCP server for one request, acting for one key. */
export function buildServer(key: AgentKey): McpServer {
  const server = new McpServer(
    { name: "inboxmill", version: process.env.npm_package_version ?? "0.1.0" },
    {
      instructions:
        "Inboxmill is an email marketing app for an online shop. You can read contacts, campaigns and reports, and prepare campaigns. " +
        "You cannot send to real people: call request_send and the owner approves or declines in Inboxmill. You can build flows and signup forms, but only the owner switches them on. Start with get_overview.",
    },
  );
  for (const def of [...readTools, ...prepareTools, ...buildTools]) register(server, key, def);
  return server;
}
