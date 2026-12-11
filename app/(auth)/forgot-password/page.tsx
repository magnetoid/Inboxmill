import Link from "next/link";
import { AuthForm } from "@/components/auth-form";
import { forgotAction } from "../actions";

export default function ForgotPassword() {
  return (
    <>
      <h1 className="font-display text-xl font-semibold">Forgot your password?</h1>
      <p className="mb-5 mt-1 text-[13px] text-muted">Enter your email and we will send you a link to choose a new one.</p>
      <AuthForm action={forgotAction} submit="Send the link" fields={[{ name: "email", label: "Email", type: "email", autoComplete: "email" }]} />
      <p className="mt-4 text-center text-[13px]">
        <Link href="/sign-in" className="text-blue hover:underline">Back to sign in</Link>
      </p>
    </>
  );
}
