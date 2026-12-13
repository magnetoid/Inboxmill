"use server";

import { cookies, headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { savePreferences } from "@/lib/contacts/topics";
import { askForCode, useCode as checkCode } from "@/lib/hub/codes";
import { cookieOptions } from "@/lib/hub/cookie";
import { COOKIE, sessionCookie, signedIn } from "@/lib/hub/session";
import { removeWishes } from "@/lib/hub/wishlist";
import { customerT } from "@/lib/i18n/server";
import { allowCaller } from "@/lib/site/limit";

const person = async () => signedIn((await cookies()).get(COOKIE)?.value);

export type SignInState = { step: "ask" | "code"; /** As typed. Empty for someone a link already named. */ email: string; error?: string };

/** Sends a code, then checks it. The same words come back whoever the address belongs to. */
export async function signInAction(before: SignInState, form: FormData): Promise<SignInState> {
  const t = await customerT();
  const caller = { headers: await headers() };
  const typed = String(form.get("email") ?? "").trim().slice(0, 320);
  const email = typed || (await person())?.email || "";
  const again = String(form.get("do")) === "ask";
  if (!allowCaller(again ? "hub-code" : "hub-check", caller, again ? 6 : 12)) return { ...before, email: typed, error: t("Please wait a minute before you try again.") };
  if (again) {
    const r = await askForCode(email);
    return r.ok ? { step: "code", email: typed } : { step: "ask", email: typed, error: t(r.error) };
  }
  const r = await checkCode(email, String(form.get("code") ?? ""));
  if (!r.ok) return { step: "code", email: typed, error: t(r.error) };
  (await cookies()).set(COOKIE, sessionCookie({ contactId: r.contactId, level: "code" }), await cookieOptions());
  redirect("/account");
}

export async function signOutAction() {
  (await cookies()).delete(COOKIE);
  redirect("/account");
}

export async function removeWishAction(form: FormData) {
  const p = await person();
  if (p) await removeWishes({ contactId: p.contactId }, [String(form.get("product") ?? "")]);
  // Not a redirect: going to the page one is on, with only a "#" added, does not draw it again.
  revalidatePath("/account");
}

/** Keeps the ticked topics. Someone already unsubscribed is not signed back up by ticking a box. */
export async function saveTopicsAction(form: FormData) {
  const p = await person();
  if (p?.status === "subscribed") await savePreferences(p.contactId, form.getAll("topic").map(String));
  revalidatePath("/account");
  redirect("/account?saved=1#emails");
}
