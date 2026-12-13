import { cookies } from "next/headers";
import { COOKIE, openLink, readAccountLink, sessionCookie } from "@/lib/hub/session";
import { cookieOptions } from "@/lib/hub/cookie";

/** The customer page's address in an email. Lets its reader see the wish list, and goes on to the page without the token in the address. */
export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const { token } = await params;
  const jar = await cookies();
  const session = await openLink(token, jar.get(COOKIE)?.value);
  if (session) jar.set(COOKIE, sessionCookie(session), await cookieOptions());
  return new Response(null, { status: 303, headers: { location: readAccountLink(token) ? "/account" : "/account?old=1", "cache-control": "no-store", "referrer-policy": "no-referrer" } });
}
