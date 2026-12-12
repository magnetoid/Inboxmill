import Link from "next/link";
import { AuthForm } from "@/components/auth-form";
import { getT } from "@/lib/i18n/server";
import { ROLE_HINT } from "@/lib/roles";
import { signedIn } from "@/lib/session";
import { findInvitation } from "@/lib/team";
import { currentWorkspace } from "@/lib/workspace/context";
import { acceptInviteAction, joinInviteAction } from "../../actions";
import { titled } from "@/lib/page-title";
import { m } from "@/lib/i18n/translate";

export const dynamic = "force-dynamic";

export const generateMetadata = titled(m("Invitation"));

export default async function Invite({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const inv = await findInvitation(token);
  const t = await getT();
  if (!inv)
    return (
      <>
        <h1 className="font-display text-xl font-semibold">{t("This invitation does not work")}</h1>
        <p className="mb-5 mt-1 text-[13px] text-muted">{t("It has expired, was withdrawn or was already used. Ask the person who invited you for a new one.")}</p>
        <Link href="/sign-in" className="text-[13px] text-blue hover:underline">{t("Sign in instead")}</Link>
      </>
    );
  const ws = await currentWorkspace();
  const where = ws.id ? ws.name : "Inboxmill";
  const intro = (
    <p className="mb-5 mt-1 text-[13px] text-muted">
      {t("You are invited as {role, select, owner {owner} admin {admin} editor {editor} other {viewer}}.", { role: inv.role })} {t(ROLE_HINT[inv.role])}
    </p>
  );

  if (inv.hasAccount) {
    const me = await signedIn();
    if (me?.email.toLowerCase() === inv.email)
      return (
        <>
          <h1 className="font-display text-xl font-semibold">{t("Join {name}", { name: where })}</h1>
          {intro}
          <AuthForm action={joinInviteAction} submit={t("Join {name}", { name: where })} hidden={{ token }} fields={[]} />
        </>
      );
    return (
      <>
        <h1 className="font-display text-xl font-semibold">{t("Join {name}", { name: where })}</h1>
        {intro}
        <p className="mb-4 text-[13px]">
          {me
            ? t("{email} already has an Inboxmill account. Sign in with it here (you are signed in as {me}), and you can join.", { email: inv.email, me: me.email })
            : t("{email} already has an Inboxmill account. Sign in with it here, and you can join.", { email: inv.email })}
        </p>
        <Link href={`/sign-in?next=${encodeURIComponent(`/invite/${token}`)}`} className="inline-flex rounded-lg bg-blue px-4 py-2 text-[13px] font-semibold text-white hover:bg-[#1b39c4]">
          {t("Sign in as {email}", { email: inv.email })}
        </Link>
      </>
    );
  }

  return (
    <>
      <h1 className="font-display text-xl font-semibold">{t("Join {name}", { name: where })}</h1>
      {intro}
      <AuthForm
        action={acceptInviteAction}
        submit={t("Make my account")}
        hidden={{ token }}
        fields={[
          { name: "email", label: t("Email"), type: "email", autoComplete: "email", value: inv.email },
          { name: "name", label: t("Your name"), type: "text", autoComplete: "name" },
          { name: "password", label: t("Password"), type: "password", autoComplete: "new-password", hint: t("At least 10 characters.") },
        ]}
      />
    </>
  );
}
