import { handleMailHook } from "@/lib/providers/hooks";

/** Postmark, Resend, Mailgun and SendGrid post bounce and complaint reports here. */
export async function POST(req: Request, { params }: { params: Promise<{ connector: string; token: string }> }) {
  const { connector, token } = await params;
  let body: unknown;
  try {
    const text = await req.text();
    if (text.length > 1_000_000) return new Response("Too large", { status: 413 });
    body = JSON.parse(text);
  } catch {
    return new Response("Bad request", { status: 400 });
  }
  const done = await handleMailHook(connector, token, body, req.headers);
  if (done === "retry") return new Response("Try again later", { status: 503, headers: { "Retry-After": "60" } });
  return done ? new Response("OK") : new Response("Not found", { status: 404 });
}
