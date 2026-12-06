"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { createOwner, getAuth, ownerExists, signIn } from "@/lib/auth";

export type FormState = { error?: string } | undefined;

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
  redirect("/");
}

export async function signOutAction() {
  await getAuth().api.signOut({ headers: await headers() });
  redirect("/sign-in");
}

export async function needsSetup() {
  return !(await ownerExists());
}
