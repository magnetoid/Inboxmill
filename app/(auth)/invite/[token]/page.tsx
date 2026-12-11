import Link from "next/link";
import { AuthForm } from "@/components/auth-form";
import { ROLE_HINT, ROLE_LABEL } from "@/lib/roles";
import { findInvitation } from "@/lib/team";
import { acceptInviteAction } from "../../actions";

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
  return (
    <>
      <h1 className="font-display text-xl font-semibold">Join Inboxmill</h1>
      <p className="mb-5 mt-1 text-[13px] text-muted">
        You are invited as {ROLE_LABEL[inv.role].toLowerCase()}. {ROLE_HINT[inv.role]}
      </p>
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
