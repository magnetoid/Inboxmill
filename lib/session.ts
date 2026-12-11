import "server-only";
import { eq } from "drizzle-orm";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { user } from "@/db/schema";
import { getAuth, ownerExists } from "./auth";
import { can, isRole, type Permission, type Role } from "./roles";

export type User = { id: string; email: string; name: string; role: Role };

export const NOT_ALLOWED = "Your role cannot do this. Ask the owner or an admin.";
export class NotAllowed extends Error {
  constructor() {
    super(NOT_ALLOWED);
    this.name = "NotAllowed";
  }
}

/** The signed-in person, or nobody. Reads the role from the database, so a change applies at once. */
export async function currentUser(h?: Headers): Promise<User | null> {
  const s = await getAuth().api.getSession({ headers: h ?? (await headers()) });
  if (!s) return null;
  const [row] = await db.select({ role: user.role }).from(user).where(eq(user.id, s.user.id));
  if (!row || !isRole(row.role)) return null;
  return { id: s.user.id, email: s.user.email, name: s.user.name, role: row.role };
}

/**
 * The signed-in person, if their role has `permission`.
 * Nobody signed in: a redirect to sign-in (or setup on a fresh install). Signed in without the permission: throws NotAllowed.
 */
export async function requireUser(permission: Permission): Promise<User> {
  const u = await currentUser();
  if (!u) redirect((await ownerExists()) ? "/sign-in" : "/setup");
  if (!can(u.role, permission)) throw new NotAllowed();
  return u;
}

/** For route handlers: the person, or a Response to send back. */
export async function userForRoute(req: Request, permission: Permission): Promise<User | Response> {
  const u = await currentUser(req.headers);
  if (!u) return Response.json({ error: "Sign in again." }, { status: 401 });
  if (!can(u.role, permission)) return Response.json({ error: NOT_ALLOWED }, { status: 403 });
  return u;
}
