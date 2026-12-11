import { z } from "zod";
import { env } from "@/lib/env";
import { ALL_TOOLS } from "@/lib/mcp/server";
import type { ToolDef } from "@/lib/mcp/tool";
import { ROUTES } from "./routes";

type Json = Record<string, unknown>;
const schemaOf = (shape: z.ZodRawShape): Json => z.toJSONSchema(z.object(shape), { unrepresentable: "any", io: "input" }) as Json;
const errorRef = { description: "An error in plain words.", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } };

/** An OpenAPI 3.1 description of the REST API, made from the routes and the tools' own input rules. */
export function openApi(): Json {
  const tools = new Map(ALL_TOOLS.map((t) => [t.name, t as ToolDef]));
  const paths: Record<string, Json> = {};
  for (const route of ROUTES) {
    const def = tools.get(route.tool);
    if (!def) continue;
    const pathParams = [...route.path.matchAll(/:(\w+)/g)].map((m) => m[1]);
    const rest = Object.fromEntries(Object.entries(def.input).filter(([k]) => !pathParams.includes(k))) as z.ZodRawShape;
    const all = schemaOf(rest);
    const props = (all.properties ?? {}) as Record<string, Json>;
    const required = new Set((all.required as string[] | undefined) ?? []);
    const parameters: Json[] = pathParams.map((name) => ({ name, in: "path", required: true, schema: { type: "string", format: "uuid" } }));
    if (route.method === "GET") for (const [name, schema] of Object.entries(props)) parameters.push({ name, in: "query", required: required.has(name), schema, description: schema.description });
    const op: Json = {
      operationId: route.tool,
      summary: def.title,
      description: def.description + (def.access === "prepare" ? "\n\nNeeds a key that may prepare." : ""),
      tags: [route.group],
      parameters,
      responses: { "200": { description: "Done.", content: { "application/json": { schema: {} } } }, "400": errorRef, "401": errorRef, "403": errorRef, "404": errorRef, "422": errorRef, "429": errorRef },
    };
    if (route.method !== "GET" && Object.keys(props).length) op.requestBody = { required: required.size > 0, content: { "application/json": { schema: all } } };
    const at = route.path.replace(/:(\w+)/g, "{$1}");
    paths[at] = { ...(paths[at] ?? {}), [route.method.toLowerCase()]: op };
  }
  paths["/tools/{name}"] = {
    post: {
      operationId: "call_tool",
      summary: "Call any tool by name",
      description: "Every tool agents have over MCP, by its name, with its input as the JSON body. For the few that have no route of their own above.",
      tags: ["Tools"],
      parameters: [{ name: "name", in: "path", required: true, schema: { type: "string", enum: ALL_TOOLS.map((t) => t.name) } }],
      requestBody: { content: { "application/json": { schema: { type: "object" } } } },
      responses: { "200": { description: "Done." }, "400": errorRef, "403": errorRef, "404": errorRef, "422": errorRef },
    },
  };
  return {
    openapi: "3.1.0",
    info: {
      title: "Inboxmill API",
      version: "1",
      description:
        "Read and prepare your audience, campaigns, flows, forms and social posts. Sending, posting and spending always wait for the owner's approval in Inboxmill. " +
        "Make a key under Settings → Agent access and send it as `Authorization: Bearer imk_…`. 120 requests a minute per key.",
    },
    servers: [{ url: `${env.APP_URL}/api/v1` }],
    security: [{ bearer: [] }],
    components: {
      securitySchemes: { bearer: { type: "http", scheme: "bearer" } },
      schemas: { Error: { type: "object", properties: { error: { type: "string" } }, required: ["error"] } },
    },
    paths,
  };
}
