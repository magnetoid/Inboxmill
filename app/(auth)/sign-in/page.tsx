import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthForm } from "@/components/auth-form";
import { getT } from "@/lib/i18n/server";
import { needsSetup, signInAction } from "../actions";
import { titled } from "@/lib/page-title";
import { m } from "@/lib/i18n/translate";

// Asks the database on every visit; without this the answer is fixed when the app is built,
// and the build fails where no database is reachable (the Docker image).
export const dynamic = "force-dynamic";

export const generateMetadata = titled(m("Sign in"));

export default async function SignIn({ searchParams }: { searchParams: Promise<{ reset?: string; next?: string }> }) {
  if (await needsSetup()) redirect("/setup");
  const { reset, next } = await searchParams;
  const t = await getT();
  return (
    <>
      <h1 className="font-display text-xl font-semibold">{t("Sign in")}</h1>
      <p className="mb-5 mt-1 text-[13px] text-muted">{t("Use your Inboxmill account.")}</p>
      {reset === "done" && (
        <p role="status" className="mb-4 rounded-lg bg-leaf-soft px-3 py-2 text-[13px] text-leaf">
          {t("Your new password is set. Sign in with it.")}
        </p>
      )}
      <AuthForm
        action={signInAction}
        submit={t("Sign in")}
        hidden={next ? { next } : undefined}
        fields={[
          { name: "email", label: t("Email"), type: "email", autoComplete: "email" },
          { name: "password", label: t("Password"), type: "password", autoComplete: "current-password" },
        ]}
      />
      <p className="mt-4 text-center text-[13px]">
        <Link href="/forgot-password" className="text-blue hover:underline">
          {t("Forgot your password?")}
        </Link>
      </p>
    </>
  );
}
