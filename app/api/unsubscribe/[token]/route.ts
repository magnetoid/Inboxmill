import { verifyToken } from "@/lib/crypto";
import { baseUrl } from "@/lib/workspace/context";
import { recordUnsubscribe } from "@/lib/campaigns/events";

/** Some mail apps open this address in a browser instead. Show the page; opening it changes nothing. */
export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (verifyToken(token)?.k !== "u") return new Response("", { status: 404 });
  return Response.redirect(new URL(`/u/${token}`, await baseUrl()), 302);
}

/** One-click unsubscribe (RFC 8058): mail apps POST here from their own "Unsubscribe" button. */
export async function POST(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const t = verifyToken((await params).token);
  if (t?.k !== "u") return new Response("", { status: 404 });
  // A test email has no send row; answer 200 so the mail app shows success.
  await recordUnsubscribe(t.s);
  return new Response("", { status: 200 });
}
