import Link from "next/link";
import { AuthForm } from "@/components/auth-form";
import { ROLE_HINT, ROLE_LABEL } from "@/lib/roles";
import { signedIn } from "@/lib/session";
import { findInvitation } from "@/lib/team";
import { currentWorkspace } from "@/lib/workspace/context";
import { acceptInviteAction, joinInviteAction } from "../../actions";

export const dynamic = "force-dynamic";

export default async function Invite({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const inv = await findInvitation(token);
  if (!inv)
    return (
      <>
        <h1 className="font-display text-xl font-semibold">This invitation does not work</h1>
        <p className="mb-5 mt-1 text-[13px] text-muted">It has expired, was withdrawn or was already used. Ask the person who invited you for a new one.</p>
        <Link href="/sign-in" className="text-[13px] text-blue hover:underline">Sign in instead</Link>
      </>
    );
  const ws = await currentWorkspace();
  const where = ws.id ? ws.name : "Inboxmill";
  const intro = (
    <p className="mb-5 mt-1 text-[13px] text-muted">
      You are invited as {ROLE_LABEL[inv.role].toLowerCase()}. {ROLE_HINT[inv.role]}
    </p>
  );

  if (inv.hasAccount) {
    const me = await signedIn();
    if (me?.email.toLowerCase() === inv.email)
      return (
        <>
          <h1 className="font-display text-xl font-semibold">Join {where}</h1>
          {intro}
          <AuthForm action={joinInviteAction} submit={`Join ${where}`} hidden={{ token }} fields={[]} />
        </>
      );
    return (
      <>
        <h1 className="font-display text-xl font-semibold">Join {where}</h1>
        {intro}
        <p className="mb-4 text-[13px]">
          {inv.email} already has an Inboxmill account. Sign in with it here{me ? ` (you are signed in as ${me.email})` : ""}, and you can join.
        </p>
        <Link href={`/sign-in?next=${encodeURIComponent(`/invite/${token}`)}`} className="inline-flex rounded-lg bg-blue px-4 py-2 text-[13px] font-semibold text-white hover:bg-[#1b39c4]">
          Sign in as {inv.email}
        </Link>
      </>
    );
  }

  return (
    <>
      <h1 className="font-display text-xl font-semibold">Join {where}</h1>
      {intro}
      <AuthForm
        action={acceptInviteAction}
        submit="Make my account"
        hidden={{ token }}
        fields={[
          { name: "email", label: "Email", type: "email", autoComplete: "email", value: inv.email },
          { name: "name", label: "Your name", type: "text", autoComplete: "name" },
          { name: "password", label: "Password", type: "password", autoComplete: "new-password", hint: "At least 10 characters." },
        ]}
      />
    </>
  );
}
