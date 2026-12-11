"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { createOwner, getAuth, isApiError, joinWithInvitation, ownerExists, signIn, signUpInvited } from "@/lib/auth";
import { getT } from "@/lib/i18n/server";
import { signedIn } from "@/lib/session";
import { getActiveProvider } from "@/lib/providers";
import { allowIp, callerIp } from "@/lib/site/limit";
import { findInvitation, recordJoined } from "@/lib/team";

export type FormState = { error?: string; ok?: string } | undefined;

export async function setupAction(_: FormState, form: FormData): Promise<FormState> {
  const name = String(form.get("name") ?? "").trim();
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const password = String(form.get("password") ?? "");
  const t = await getT();
  if (!name) return { error: t("Enter your name.") };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: t("Enter a valid email address.") };
  try {
    await createOwner({ name, email, password }, await headers());
  } catch (e) {
    return { error: e instanceof Error ? t(e.message) : t("Setup failed. Try again.") };
  }
  redirect("/");
}

export async function signInAction(_: FormState, form: FormData): Promise<FormState> {
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const password = String(form.get("password") ?? "");
  const r = await signIn(email, password, await headers());
  if ("error" in r) return { error: (await getT())(r.error) };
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

export async function forgotAction(_: FormState, form: FormData): Promise<FormState> {
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const t = await getT();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: t("Enter a valid email address.") };
  const h = await headers();
  if (!allowIp("password-reset", callerIp({ headers: h }), RESETS_PER_MINUTE)) return { error: t("Too many tries. Wait a minute and try again.") };
  if (!(await getActiveProvider()))
    return { error: t("No mail provider is connected, so Inboxmill cannot email a reset link. Ask the owner to set a new password for you, or run \"pnpm reset-password\" on the server.") };
  try {
    await getAuth().api.requestPasswordReset({ body: { email, redirectTo: "/reset-password" }, headers: h });
  } catch (e) {
    // The same answer whether or not the address has an account, and whether or not the email went out.
    if (!isApiError(e)) console.error("[auth] reset email failed", e);
  }
  return { ok: t("If an account uses this address, we emailed it a link. The link works for an hour.") };
}

export async function resetAction(_: FormState, form: FormData): Promise<FormState> {
  const token = String(form.get("token") ?? "");
  const password = String(form.get("password") ?? "");
  const t = await getT();
  if (password.length < 10) return { error: t("Use a password of at least 10 characters.") };
  try {
    await getAuth().api.resetPassword({ body: { token, newPassword: password }, headers: await headers() });
  } catch (e) {
    if (isApiError(e)) return { error: t("This link has expired or was already used. Ask for a new one.") };
    throw e;
  }
  redirect("/sign-in?reset=done");
}

export async function acceptInviteAction(_: FormState, form: FormData): Promise<FormState> {
  const inv = await findInvitation(String(form.get("token") ?? ""));
  const t = await getT();
  if (!inv) return { error: t("This invitation is no longer valid. Ask for a new one.") };
  const name = String(form.get("name") ?? "").trim();
  if (!name) return { error: t("Enter your name.") };
  try {
    const r = await signUpInvited(inv.id, { name, email: inv.email, password: String(form.get("password") ?? "") }, await headers());
    await recordJoined({ id: r.user.id, email: inv.email }, inv.role);
  } catch (e) {
    return { error: e instanceof Error ? t(e.message) : t("That did not work. Try again.") };
  }
  redirect("/");
}

/** Someone who already has an account, signed in as the invited address, joins the workspace. */
export async function joinInviteAction(_: FormState, form: FormData): Promise<FormState> {
  const inv = await findInvitation(String(form.get("token") ?? ""));
  const t = await getT();
  if (!inv) return { error: t("This invitation is no longer valid. Ask for a new one.") };
  const me = await signedIn();
  if (!me) return { error: t("Sign in first.") };
  if (me.email.toLowerCase() !== inv.email) return { error: t("This invitation is for {email}. Sign in with that address.", { email: inv.email }) };
  if (!(await joinWithInvitation(inv.id, me))) return { error: t("This invitation is no longer valid. Ask for a new one.") };
  await recordJoined({ id: me.id, email: inv.email }, inv.role);
  redirect("/");
}
