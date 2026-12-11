import "server-only";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getAuth, ownerExists } from "./auth";
import { currentWorkspace } from "./workspace/context";
import { roleIn } from "./workspace/service";
import { can, isRole, type Permission, type Role } from "./roles";
import { m } from "./i18n/translate";

export type User = { id: string; email: string; name: string; role: Role };

export const NOT_ALLOWED = m("Your role cannot do this. Ask the owner or an admin.");
export class NotAllowed extends Error {
  constructor() {
    super(NOT_ALLOWED);
    this.name = "NotAllowed";
  }
}

export const NOT_A_MEMBER = m("You do not belong to this workspace.");

/** Whoever is signed in, whatever workspace this is. */
export async function signedIn(h?: Headers): Promise<{ id: string; email: string; name: string } | null> {
  const s = await getAuth().api.getSession({ headers: h ?? (await headers()) });
  return s ? { id: s.user.id, email: s.user.email, name: s.user.name } : null;
}

/** The signed-in person with their role in the current workspace, or nobody. Reads the role each time, so a change applies at once. */
export async function currentUser(h?: Headers): Promise<User | null> {
  const s = await signedIn(h);
  if (!s) return null;
  const role = await roleIn(await currentWorkspace(), s.id);
  return role && isRole(role) ? { ...s, role } : null;
}

/**
 * The signed-in person, if their role has `permission`.
 * Nobody signed in: a redirect to sign-in (or setup on a fresh install). Signed in without the permission: throws NotAllowed.
 */
export async function requireUser(permission: Permission): Promise<User> {
  const s = await signedIn();
  if (!s) redirect((await ownerExists()) ? "/sign-in" : "/setup");
  const u = await currentUser();
  // Signed in, but to an account that has no place here: show where they do belong.
  if (!u) redirect("/no-access");
  if (!can(u.role, permission)) throw new NotAllowed();
  return u;
}

/** For route handlers: the person, or a Response to send back. */
export async function userForRoute(req: Request, permission: Permission): Promise<User | Response> {
  const s = await signedIn(req.headers);
  if (!s) return Response.json({ error: m("Sign in again.") }, { status: 401 });
  const u = await currentUser(req.headers);
  if (!u) return Response.json({ error: NOT_A_MEMBER }, { status: 403 });
  if (!can(u.role, permission)) return Response.json({ error: NOT_ALLOWED }, { status: 403 });
  return u;
}
