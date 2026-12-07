import { redirect } from "next/navigation";
import { AuthForm } from "@/components/auth-form";
import { needsSetup, signInAction } from "../actions";

// Asks the database on every visit; without this the answer is fixed when the app is built,
// and the build fails where no database is reachable (the Docker image).
export const dynamic = "force-dynamic";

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
