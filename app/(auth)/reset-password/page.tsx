import Link from "next/link";
import { AuthForm } from "@/components/auth-form";
import { resetAction } from "../actions";

export default async function ResetPassword({ searchParams }: { searchParams: Promise<{ token?: string; error?: string }> }) {
  const { token, error } = await searchParams;
  if (!token || error)
    return (
      <>
        <h1 className="font-display text-xl font-semibold">This link does not work</h1>
        <p className="mb-5 mt-1 text-[13px] text-muted">It has expired or was already used. Links work for an hour, and once.</p>
        <Link href="/forgot-password" className="inline-flex h-10 w-full items-center justify-center rounded-lg bg-blue text-[14px] font-semibold text-white hover:bg-[#1b39c4]">
          Ask for a new link
        </Link>
      </>
    );
  return (
    <>
      <h1 className="font-display text-xl font-semibold">Choose a new password</h1>
      <p className="mb-5 mt-1 text-[13px] text-muted">You will be signed out everywhere else.</p>
      <AuthForm
        action={resetAction}
        submit="Set the password"
        hidden={{ token }}
        fields={[{ name: "password", label: "New password", type: "password", autoComplete: "new-password", hint: "At least 10 characters." }]}
      />
    </>
  );
}
