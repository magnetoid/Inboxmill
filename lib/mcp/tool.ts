import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { AgentAccess, AgentKey } from "./keys";
import { recordAction } from "./activity";

/** An error whose message is meant for the agent and is shown to it as written. */
export class ToolError extends Error {}

export type ToolDef<S extends z.ZodRawShape = z.ZodRawShape> = {
  name: string;
  title: string;
  description: string;
  access: AgentAccess;
  input: S;
  /** A few words for the activity record: ids and names, never message bodies or lists of people. */
  summary(args: z.infer<z.ZodObject<S>>): string;
  run(args: z.infer<z.ZodObject<S>>, key: AgentKey): Promise<unknown>;
};

/** Keeps the type of `input` tied to `run` and `summary`. */
export const tool = <S extends z.ZodRawShape>(def: ToolDef<S>) => def as unknown as ToolDef;

export const READ_ONLY = "This key is read only.";
const text = (t: string, isError = false) => ({ content: [{ type: "text" as const, text: t }], isError });

/** Adds a tool to the server: checks what the key may do, runs it, answers in plain words, and notes the call. */
export function register(server: McpServer, key: AgentKey, def: ToolDef): void {
  server.registerTool(def.name, { title: def.title, description: def.description, inputSchema: def.input }, async (args: Record<string, unknown>) => {
    let summary = "";
    try {
      summary = def.summary(args);
    } catch {}
    const refuse = async (message: string) => {
      await recordAction({ keyId: key.id, tool: def.name, summary, ok: false, error: message });
      return text(message, true);
    };
    if (def.access === "prepare" && key.access !== "prepare") return refuse(READ_ONLY);
    try {
      const result = await def.run(args, key);
      await recordAction({ keyId: key.id, tool: def.name, summary, ok: true });
      return text(JSON.stringify(result));
    } catch (e) {
      if (e instanceof ToolError) return refuse(e.message);
      // Never show the agent what went wrong inside: it could hold database or file details.
      console.error(`[mcp] ${def.name} failed:`, e);
      return refuse("Something went wrong on the server.");
    }
  });
}

export const idArg = (what: string) => z.uuid().describe(`The ${what}'s id.`);
export const pageArg = z.number().int().min(1).max(10_000).optional().describe("Page number, starting at 1. 50 per page.");
export const PAGE_SIZE = 50;
