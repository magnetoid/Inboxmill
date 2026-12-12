import Link from "next/link";
import { AuthForm } from "@/components/auth-form";
import { getT } from "@/lib/i18n/server";
import { forgotAction } from "../actions";
import { titled } from "@/lib/page-title";
import { m } from "@/lib/i18n/translate";

export const generateMetadata = titled(m("Forgot your password?"));

export default async function ForgotPassword() {
  const t = await getT();
  return (
    <>
      <h1 className="font-display text-xl font-semibold">{t("Forgot your password?")}</h1>
      <p className="mb-5 mt-1 text-[13px] text-muted">{t("Enter your email and we will send you a link to choose a new one.")}</p>
      <AuthForm action={forgotAction} submit={t("Send the link")} fields={[{ name: "email", label: t("Email"), type: "email", autoComplete: "email" }]} />
      <p className="mt-4 text-center text-[13px]">
        <Link href="/sign-in" className="text-blue hover:underline">{t("Back to sign in")}</Link>
      </p>
    </>
  );
}
