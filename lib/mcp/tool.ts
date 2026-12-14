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

export type Outcome = { ok: true; result: unknown } | { ok: false; error: string; kind: "refused" | "invalid" | "not_found" | "failed" };
const NOT_FOUND = /^No [\w ]+ with that id\.$/;

/**
 * Runs one tool for one key, the same way for agents (MCP) and for the REST API: checks what the key may
 * do and the input, runs it, and notes the call. `via` says which door the call came through.
 */
export async function invoke(def: ToolDef, key: AgentKey, raw: unknown, via: "mcp" | "api" = "mcp"): Promise<Outcome> {
  const parsed = z.object(def.input).strict().safeParse(raw ?? {});
  let summary = "";
  if (parsed.success) {
    try {
      summary = def.summary(parsed.data);
    } catch {}
  }
  const tool = via === "api" ? `api: ${def.name}` : def.name;
  const refuse = async (error: string, kind: Exclude<Outcome, { ok: true }>["kind"]): Promise<Outcome> => {
    await recordAction({ keyId: key.id, tool, summary, ok: false, error });
    return { ok: false, error, kind };
  };
  if (def.access === "prepare" && key.access !== "prepare") return refuse(READ_ONLY, "refused");
  if (!parsed.success) return refuse(z.prettifyError(parsed.error).slice(0, 1000), "invalid");
  try {
    const result = await def.run(parsed.data, key);
    await recordAction({ keyId: key.id, tool, summary, ok: true });
    return { ok: true, result };
  } catch (e) {
    if (e instanceof ToolError) return refuse(e.message, NOT_FOUND.test(e.message) ? "not_found" : "refused");
    // Never show the caller what went wrong inside: it could hold database or file details.
    console.error(`[${via}] ${def.name} failed:`, e);
    return refuse("Something went wrong on the server.", "failed");
  }
}

/** Adds a tool to the server: checks what the key may do, runs it, answers in plain words, and notes the call. */
export function register(server: McpServer, key: AgentKey, def: ToolDef): void {
  server.registerTool(def.name, { title: def.title, description: def.description, inputSchema: def.input }, async (args: Record<string, unknown>) => {
    const out = await invoke(def, key, args);
    return out.ok ? text(JSON.stringify(out.result)) : text(out.error, true);
  });
}

export const idArg = (what: string) => z.uuid().describe(`The ${what}'s id.`);
export const daysArg = z.number().int().min(1).max(365).optional().describe("How many days back, with today. Default 30.");
export const pageArg = z.number().int().min(1).max(10_000).optional().describe("Page number, starting at 1. 50 per page.");
export const PAGE_SIZE = 50;
