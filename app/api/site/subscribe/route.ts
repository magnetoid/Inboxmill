import { completeSignup, subscribe } from "@/lib/site/subscribe";
import { customerT } from "@/lib/i18n/server";
import { allowCaller, CORS, readSmallJson } from "@/lib/site/limit";

const json = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "content-type": "application/json", "cache-control": "no-store" } });

/** A signup from a form on the shop's site. */
export async function POST(req: Request): Promise<Response> {
  try {
    if (!allowCaller("subscribe", req, 10)) return json(429, { error: (await customerT())("Too many tries. Wait a minute.") });
    const body = await readSmallJson(req);
    if (body === "too-large") return json(413, { error: (await customerT())("That is too much text.") });
    if (!body) return json(400, { error: (await customerT())("Enter a valid email address.") });
    // People never see this field. A program that fills in everything gives itself away, and is told all went well.
    if (typeof body.hp === "string" && body.hp.trim()) return json(200, { ok: true });
    if (typeof body.ticket === "string") {
      const done = await completeSignup({ ticket: body.ticket, firstName: typeof body.first_name === "string" ? body.first_name : undefined, phone: typeof body.phone === "string" ? body.phone.slice(0, 40) : undefined });
      return done.ok ? json(200, { ok: true }) : json(400, { error: done.error });
    }
    const r = await subscribe({
      formId: String(body.form ?? ""),
      email: String(body.email ?? ""),
      firstName: typeof body.first_name === "string" ? body.first_name : undefined,
      visitorId: typeof body.v === "string" ? body.v : undefined,
      phone: typeof body.phone === "string" ? body.phone.slice(0, 40) : undefined,
      product: body.product,
      timeZone: body.tz,
      side: body.side,
      answers: body.answers,
      url: typeof body.url === "string" ? body.url : undefined,
    });
    return r.ok ? json(200, r) : json(400, { error: r.error });
  } catch (e) {
    // Whatever went wrong, the shop's page gets an answer it can read.
    console.error("[site] signup failed", e instanceof Error ? e.message : e);
    const t = await customerT().catch(() => null);
    return json(500, { error: t ? t("That did not work. Try again in a moment.") : "That did not work. Try again in a moment." });
  }
}

export const OPTIONS = async () => new Response(null, { status: 204, headers: CORS });
