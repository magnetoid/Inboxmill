import { z } from "zod";
import { verifyKey, type AgentKey } from "@/lib/mcp/keys";
import { allow } from "@/lib/mcp/rate-limit";
import { ALL_TOOLS } from "@/lib/mcp/server";
import { invoke, READ_ONLY, type ToolDef } from "@/lib/mcp/tool";
import { matchRoute } from "./routes";

const MAX_BODY_BYTES = 1_000_000;
export const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });
const fail = (status: number, error: string, headers: Record<string, string> = {}) => json(status, { error }, headers);

export const toolByName = (name: string): ToolDef | undefined => ALL_TOOLS.find((t) => t.name === name);

/** A query string value as the tool wants it: kept as text when the tool takes text, otherwise read as JSON (numbers, true/false, objects). */
function fromQuery(def: ToolDef, query: URLSearchParams): Record<string, unknown> {
  const out: Record<string, unknown> = Object.create(null);
  for (const [k, v] of query) {
    // Own keys only: "constructor" and the like must count as unknown, not as Object's own methods.
    const schema = Object.hasOwn(def.input, k) ? (def.input as Record<string, z.ZodType>)[k] : undefined;
    if (!schema || schema.safeParse(v).success) {
      out[k] = v;
      continue;
    }
    try {
      out[k] = JSON.parse(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

async function readBody(req: Request): Promise<{ ok: true; value: Record<string, unknown> } | { ok: false; res: Response }> {
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return { ok: false, res: fail(413, "That request is too large.") };
  const raw = await req.text();
  if (raw.length > MAX_BODY_BYTES) return { ok: false, res: fail(413, "That request is too large.") };
  if (!raw.trim()) return { ok: true, value: {} };
  try {
    const v = JSON.parse(raw);
    if (v && typeof v === "object" && !Array.isArray(v)) return { ok: true, value: v };
  } catch {}
  return { ok: false, res: fail(400, "The body must be a JSON object.") };
}

async function authorize(req: Request): Promise<{ ok: true; key: AgentKey } | { ok: false; res: Response }> {
  const bearer = /^Bearer ([^\s]+)$/.exec(req.headers.get("authorization") ?? "");
  const key = await verifyKey(bearer?.[1]);
  // The same answer for a missing, wrong and revoked key: a stranger learns nothing.
  if (!key) return { ok: false, res: fail(401, "Unauthorized. Send your key as: Authorization: Bearer imk_…", { "www-authenticate": "Bearer" }) };
  if (!allow(key.id)) return { ok: false, res: fail(429, "Too many requests. Wait a minute.", { "retry-after": "60" }) };
  return { ok: true, key };
}

async function run(def: ToolDef, key: AgentKey, args: Record<string, unknown>): Promise<Response> {
  const out = await invoke(def, key, args, "api");
  if (out.ok) return json(200, out.result ?? {});
  const status = out.kind === "invalid" ? 400 : out.kind === "not_found" ? 404 : out.kind === "failed" ? 500 : out.error === READ_ONLY ? 403 : 422;
  return fail(status, out.error);
}

/** One request to /api/v1/… . `path` is the part after /api/v1. */
export async function handleApi(req: Request, path: string): Promise<Response> {
  const method = req.method.toUpperCase();
  const auth = await authorize(req);
  if (!auth.ok) return auth.res;

  // Any tool by name, for what has no route of its own.
  const named = /^\/tools\/([a-z_]+)$/.exec(path);
  if (named) {
    if (method !== "POST") return fail(405, "Use POST.", { allow: "POST" });
    const def = toolByName(named[1]);
    if (!def) return fail(404, "No tool with that name.");
    const body = await readBody(req);
    return body.ok ? run(def, auth.key, body.value) : body.res;
  }

  const found = matchRoute(method, path);
  if (!found) return fail(404, "No such endpoint. The list is at /api/v1/openapi.json");
  if ("allowed" in found) return fail(405, `Use ${found.allowed.join(" or ")}.`, { allow: found.allowed.join(", ") });
  const def = toolByName(found.route.tool)!;
  let args: Record<string, unknown>;
  if (method === "GET") args = fromQuery(def, new URL(req.url).searchParams);
  else {
    const body = await readBody(req);
    if (!body.ok) return body.res;
    args = body.value;
  }
  return run(def, auth.key, { ...args, ...found.params });
}
