import { redirect } from "next/navigation";
import { AuthForm } from "@/components/auth-form";
import { needsSetup, signInAction } from "../actions";

export default async function SignIn() {
  if (await needsSetup()) redirect("/setup");
  return (
    <>
      <h1 className="font-display text-xl font-semibold">Sign in</h1>
      <p className="mb-5 mt-1 text-[13px] text-muted">Use the account you created when you set up Inboxmill.</p>
      <AuthForm
        action={signInAction}
        submit="Sign in"
        fields={[
          { name: "email", label: "Email", type: "email", autoComplete: "email" },
          { name: "password", label: "Password", type: "password", autoComplete: "current-password" },
        ]}
      />
    </>
  );
}
