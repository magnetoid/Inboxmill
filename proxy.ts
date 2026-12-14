import { NextResponse, type NextRequest } from "next/server";
import { getSessionCookie } from "better-auth/cookies";
import { workspaceForHost, WorkspaceNotFound } from "@/lib/workspace/context";

const PUBLIC = [/^\/sign-in$/, /^\/setup$/, /^\/forgot-password$/, /^\/reset-password$/, /^\/invite\/[\w-]+$/, /^\/api\/auth\//, /^\/t\//, /^\/u\//, /^\/r\//, /^\/q\//, /^\/p\//, /^\/a\//, /^\/account$/, /^\/api\/reviews\//, /^\/api\/surveys\//, /^\/api\/unsubscribe\//, /^\/api\/webhooks\//, /^\/api\/mcp$/, /^\/api\/v1\//, /^\/api\/site\//, /^\/s\.js$/, /^\/inboxmill-sw\.js$/, /^\/c\//, /^\/m\//];

// First: does this address belong to a workspace? A subdomain nobody has gets a 404, never the main workspace.
// Then an optimistic check only: is there a session cookie at all? requireUser() does the real check.
export async function proxy(req: NextRequest) {
  try {
    await workspaceForHost(req.headers.get("host"));
  } catch (e) {
    if (e instanceof WorkspaceNotFound) return new NextResponse("There is no Inboxmill workspace at this address.", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
    throw e;
  }
  const { pathname } = req.nextUrl;
  if (PUBLIC.some((r) => r.test(pathname))) return NextResponse.next();
  if (getSessionCookie(req)) return NextResponse.next();
  return NextResponse.redirect(new URL("/sign-in", req.url));
}

export const config = {
  // Uploads stay out: a request that passes through here is held in memory and cut off at 10 MB.
  matcher: ["/((?!_next/|api/media$|favicon.ico|.*\\.(?:png|jpg|svg|ico|webp)$).*)"],
};
