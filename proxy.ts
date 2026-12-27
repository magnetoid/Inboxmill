import { NextResponse, type NextRequest } from "next/server";
import { getSessionCookie } from "better-auth/cookies";
import { getEnv } from "@/lib/env";
import { workspaceForHost, WorkspaceNotFound } from "@/lib/workspace/context";

const PUBLIC = [/^\/sign-in$/, /^\/setup$/, /^\/forgot-password$/, /^\/reset-password$/, /^\/invite\/[\w-]+$/, /^\/api\/auth\//, /^\/t\//, /^\/u\//, /^\/r\//, /^\/q\//, /^\/p\//, /^\/a\//, /^\/account$/, /^\/api\/reviews\//, /^\/api\/surveys\//, /^\/api\/unsubscribe\//, /^\/api\/webhooks\//, /^\/api\/mcp$/, /^\/api\/v1\//, /^\/api\/site\//, /^\/s\.js$/, /^\/inboxmill-sw\.js$/, /^\/c\//, /^\/m\//];

/**
 * Browsers then keep to HTTPS for this address. Not in next.config.ts: that is read when the image is built, before APP_URL is known.
 * Only for the address itself: what runs on its subdomains is not ours to decide.
 */
function overHttps(res: NextResponse): NextResponse {
  if (/^https:/i.test(getEnv().APP_URL)) res.headers.set("strict-transport-security", "max-age=31536000");
  return res;
}

// First: does this address belong to a workspace? A subdomain nobody has gets a 404, never the main workspace.
// Then an optimistic check only: is there a session cookie at all? requireUser() does the real check.
export async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  // The host asks for this by IP, and must get an answer when the database, which knows the workspaces, does not give one.
  if (pathname === "/api/health") return NextResponse.next();
  try {
    await workspaceForHost(req.headers.get("host"));
  } catch (e) {
    if (e instanceof WorkspaceNotFound) return overHttps(new NextResponse("There is no Inboxmill workspace at this address.", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } }));
    throw e;
  }
  if (PUBLIC.some((r) => r.test(pathname))) return overHttps(NextResponse.next());
  if (getSessionCookie(req)) return overHttps(NextResponse.next());
  return overHttps(NextResponse.redirect(new URL("/sign-in", req.url)));
}

export const config = {
  // Uploads stay out: a request that passes through here is held in memory and cut off at 10 MB.
  matcher: ["/((?!_next/|api/media$|favicon.ico|.*\\.(?:png|jpg|svg|ico|webp)$).*)"],
};
