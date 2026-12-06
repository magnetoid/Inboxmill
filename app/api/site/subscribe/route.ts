import { subscribe } from "@/lib/site/subscribe";
import { allowIp, callerIp, CORS, readSmallJson } from "@/lib/site/limit";

const json = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "content-type": "application/json", "cache-control": "no-store" } });

/** A signup from a form on the shop's site. */
export async function POST(req: Request): Promise<Response> {
  if (!allowIp("subscribe", callerIp(req), 10)) return json(429, { error: "Too many tries. Wait a minute." });
  const body = await readSmallJson(req);
  if (body === "too-large") return json(413, { error: "That is too much text." });
  if (!body) return json(400, { error: "Enter a valid email address." });
  // People never see this field. A program that fills in everything gives itself away, and is told all went well.
  if (typeof body.hp === "string" && body.hp.trim()) return json(200, { ok: true });
  const r = await subscribe({
    formId: String(body.form ?? ""),
    email: String(body.email ?? ""),
    firstName: typeof body.first_name === "string" ? body.first_name : undefined,
    visitorId: typeof body.v === "string" ? body.v : undefined,
  });
  return r.ok ? json(200, { ok: true }) : json(400, { error: r.error });
}

export const OPTIONS = async () => new Response(null, { status: 204, headers: CORS });
