import "server-only";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getAuth, ownerExists } from "./auth";

export type Owner = { id: string; email: string; name: string };

/** The signed-in owner, or a redirect to sign-in (or setup on a fresh install). */
export async function requireOwner(): Promise<Owner> {
  const s = await getAuth().api.getSession({ headers: await headers() });
  if (!s) redirect((await ownerExists()) ? "/sign-in" : "/setup");
  return { id: s.user.id, email: s.user.email, name: s.user.name };
}
