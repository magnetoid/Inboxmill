import { redirect } from "next/navigation";
import { AuthForm } from "@/components/auth-form";
import { needsSetup, setupAction } from "../actions";

// Asks the database on every visit; without this the answer is fixed when the app is built,
// and the build fails where no database is reachable (the Docker image).
export const dynamic = "force-dynamic";

export default async function Setup() {
  if (!(await needsSetup())) redirect("/sign-in");
  return (
    <>
      <h1 className="font-display text-xl font-semibold">Set up Inboxmill</h1>
      <p className="mb-5 mt-1 text-[13px] text-muted">Create the owner account. You can connect your shop and mail provider next.</p>
      <AuthForm
        action={setupAction}
        submit="Create account"
        fields={[
          { name: "name", label: "Your name", type: "text", autoComplete: "name" },
          { name: "email", label: "Email", type: "email", autoComplete: "email" },
          { name: "password", label: "Password", type: "password", autoComplete: "new-password", hint: "At least 10 characters." },
        ]}
      />
    </>
  );
}
