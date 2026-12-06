import { NextResponse, type NextRequest } from "next/server";
import { getSessionCookie } from "better-auth/cookies";

const PUBLIC = [/^\/sign-in$/, /^\/setup$/, /^\/api\/auth\//, /^\/t\//, /^\/u\//, /^\/api\/unsubscribe\//, /^\/api\/webhooks\//, /^\/api\/mcp$/, /^\/api\/site\//, /^\/s\.js$/, /^\/inboxmill-sw\.js$/, /^\/c\//];

// Optimistic check only: is there a session cookie at all? requireOwner() does the real check.
export function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (PUBLIC.some((r) => r.test(pathname))) return NextResponse.next();
  if (getSessionCookie(req)) return NextResponse.next();
  return NextResponse.redirect(new URL("/sign-in", req.url));
}

export const config = {
  matcher: ["/((?!_next/|favicon.ico|.*\\.(?:png|jpg|svg|ico|webp)$).*)"],
};
