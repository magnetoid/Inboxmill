import Link from "next/link";
import { AuthForm } from "@/components/auth-form";
import { getT } from "@/lib/i18n/server";
import { resetAction } from "../actions";
import { titled } from "@/lib/page-title";
import { m } from "@/lib/i18n/translate";

export const generateMetadata = titled(m("Choose a new password"));

export default async function ResetPassword({ searchParams }: { searchParams: Promise<{ token?: string; error?: string }> }) {
  const { token, error } = await searchParams;
  const t = await getT();
  if (!token || error)
    return (
      <>
        <h1 className="font-display text-xl font-semibold">{t("This link does not work")}</h1>
        <p className="mb-5 mt-1 text-[13px] text-muted">{t("It has expired or was already used. Links work for an hour, and once.")}</p>
        <Link href="/forgot-password" className="inline-flex h-10 w-full items-center justify-center rounded-lg bg-blue text-[14px] font-semibold text-white hover:bg-[#1b39c4]">
          {t("Ask for a new link")}
        </Link>
      </>
    );
  return (
    <>
      <h1 className="font-display text-xl font-semibold">{t("Choose a new password")}</h1>
      <p className="mb-5 mt-1 text-[13px] text-muted">{t("You will be signed out everywhere else.")}</p>
      <AuthForm
        action={resetAction}
        submit={t("Set the password")}
        hidden={{ token }}
        fields={[{ name: "password", label: t("New password"), type: "password", autoComplete: "new-password", hint: t("At least 10 characters.") }]}
      />
    </>
  );
}
