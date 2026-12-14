import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AgentKey } from "./keys";
import { register } from "./tool";
import { prepareTools } from "./tools-prepare";
import { readTools } from "./tools-read";
import { buildTools } from "./tools-build";
import { pageTools } from "./tools-pages";
import { reviewTools } from "./tools-reviews";
import { hubTools } from "./tools-hub";
import { socialTools } from "./tools-social";
import { adsTools } from "./tools-ads";
import { eventTools } from "./tools-events";

/** Every tool, for agents and for the REST API alike. */
export const ALL_TOOLS = [...readTools, ...prepareTools, ...buildTools, ...pageTools, ...socialTools, ...reviewTools, ...hubTools, ...eventTools, ...adsTools];

/** An MCP server for one request, acting for one key. */
export function buildServer(key: AgentKey): McpServer {
  const server = new McpServer(
    { name: "inboxmill", version: process.env.npm_package_version ?? "0.1.0" },
    {
      instructions:
        "Inboxmill is an email marketing app for an online shop. You can read contacts, campaigns and reports, and prepare campaigns. " +
        "You cannot send to real people: call request_send and the owner approves or declines in Inboxmill. You can build flows and signup forms, but only the owner switches them on. You can write social posts, but only the owner lets them out: call request_social_post. Start with get_overview.",
    },
  );
  for (const def of ALL_TOOLS) register(server, key, def);
  return server;
}
