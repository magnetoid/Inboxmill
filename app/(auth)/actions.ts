"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { createOwner, getAuth, isApiError, joinWithInvitation, NO_MAIL, ownerExists, signIn, signUpInvited } from "@/lib/auth";
import { signedIn } from "@/lib/session";
import { getActiveProvider } from "@/lib/providers";
import { allowIp, callerIp } from "@/lib/site/limit";
import { findInvitation, recordJoined } from "@/lib/team";

export type FormState = { error?: string; ok?: string } | undefined;

export async function setupAction(_: FormState, form: FormData): Promise<FormState> {
  const name = String(form.get("name") ?? "").trim();
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const password = String(form.get("password") ?? "");
  if (!name) return { error: "Enter your name." };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: "Enter a valid email address." };
  try {
    await createOwner({ name, email, password }, await headers());
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Setup failed. Try again." };
  }
  redirect("/");
}

export async function signInAction(_: FormState, form: FormData): Promise<FormState> {
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const password = String(form.get("password") ?? "");
  const r = await signIn(email, password, await headers());
  if ("error" in r) return r;
  redirect(safeNext(form.get("next")));
}

/** Where to go after signing in: only a path on this same address. */
function safeNext(raw: FormDataEntryValue | null): string {
  const next = typeof raw === "string" ? raw : "";
  return /^\/(?![/\\])[\w\-./?=&%]*$/.test(next) ? next : "/";
}

export async function signOutAction() {
  await getAuth().api.signOut({ headers: await headers() });
  redirect("/sign-in");
}

export async function needsSetup() {
  return !(await ownerExists());
}

const RESETS_PER_MINUTE = 5;
const SENT = "If an account uses this address, we emailed it a link. The link works for an hour.";

export async function forgotAction(_: FormState, form: FormData): Promise<FormState> {
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: "Enter a valid email address." };
  const h = await headers();
  if (!allowIp("password-reset", callerIp({ headers: h }), RESETS_PER_MINUTE)) return { error: "Too many tries. Wait a minute and try again." };
  if (!(await getActiveProvider())) return { error: `${NO_MAIL} Ask the owner to set a new password for you, or run "pnpm reset-password" on the server.` };
  try {
    await getAuth().api.requestPasswordReset({ body: { email, redirectTo: "/reset-password" }, headers: h });
  } catch (e) {
    // The same answer whether or not the address has an account, and whether or not the email went out.
    if (!isApiError(e)) console.error("[auth] reset email failed", e);
  }
  return { ok: SENT };
}

export async function resetAction(_: FormState, form: FormData): Promise<FormState> {
  const token = String(form.get("token") ?? "");
  const password = String(form.get("password") ?? "");
  if (password.length < 10) return { error: "Use a password of at least 10 characters." };
  try {
    await getAuth().api.resetPassword({ body: { token, newPassword: password }, headers: await headers() });
  } catch (e) {
    if (isApiError(e)) return { error: "This link has expired or was already used. Ask for a new one." };
    throw e;
  }
  redirect("/sign-in?reset=done");
}

export async function acceptInviteAction(_: FormState, form: FormData): Promise<FormState> {
  const inv = await findInvitation(String(form.get("token") ?? ""));
  if (!inv) return { error: "This invitation is no longer valid. Ask for a new one." };
  const name = String(form.get("name") ?? "").trim();
  if (!name) return { error: "Enter your name." };
  try {
    const r = await signUpInvited(inv.id, { name, email: inv.email, password: String(form.get("password") ?? "") }, await headers());
    await recordJoined({ id: r.user.id, email: inv.email }, inv.role);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "That did not work. Try again." };
  }
  redirect("/");
}

/** Someone who already has an account, signed in as the invited address, joins the workspace. */
export async function joinInviteAction(_: FormState, form: FormData): Promise<FormState> {
  const inv = await findInvitation(String(form.get("token") ?? ""));
  if (!inv) return { error: "This invitation is no longer valid. Ask for a new one." };
  const me = await signedIn();
  if (!me) return { error: "Sign in first." };
  if (me.email.toLowerCase() !== inv.email) return { error: `This invitation is for ${inv.email}. Sign in with that address.` };
  if (!(await joinWithInvitation(inv.id, me))) return { error: "This invitation is no longer valid. Ask for a new one." };
  await recordJoined({ id: me.id, email: inv.email }, inv.role);
  redirect("/");
}
