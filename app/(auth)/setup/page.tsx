import { redirect } from "next/navigation";
import { AuthForm } from "@/components/auth-form";
import { getT } from "@/lib/i18n/server";
import { needsSetup, setupAction } from "../actions";
import { titled } from "@/lib/page-title";
import { m } from "@/lib/i18n/translate";

// Asks the database on every visit; without this the answer is fixed when the app is built,
// and the build fails where no database is reachable (the Docker image).
export const dynamic = "force-dynamic";

export const generateMetadata = titled(m("Set up Inboxmill"));

export default async function Setup() {
  if (!(await needsSetup())) redirect("/sign-in");
  const t = await getT();
  return (
    <>
      <h1 className="font-display text-xl font-semibold">{t("Set up Inboxmill")}</h1>
      <p className="mb-5 mt-1 text-[13px] text-muted">{t("Create the owner account. You can connect your shop and mail provider next.")}</p>
      <AuthForm
        action={setupAction}
        submit={t("Create account")}
        fields={[
          { name: "name", label: t("Your name"), type: "text", autoComplete: "name" },
          { name: "email", label: t("Email"), type: "email", autoComplete: "email" },
          { name: "password", label: t("Password"), type: "password", autoComplete: "new-password", hint: t("At least 10 characters.") },
        ]}
      />
    </>
  );
}
