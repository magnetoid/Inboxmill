import { redirect } from "next/navigation";
import { getT } from "@/lib/i18n/server";
import { signedIn } from "@/lib/session";
import { currentWorkspace } from "@/lib/workspace/context";
import { workspacesFor } from "@/lib/workspace/service";
import { signOutAction } from "../actions";
import { titled } from "@/lib/page-title";
import { m } from "@/lib/i18n/translate";

export const dynamic = "force-dynamic";

export const generateMetadata = titled(m("No access"));

/** Signed in, but to an account that has no place in this workspace. */
export default async function NoAccess() {
  const me = await signedIn();
  if (!me) redirect("/sign-in");
  const here = await currentWorkspace();
  const t = await getT();
  const mine = (await workspacesFor(me.id)).filter((m) => m.workspace.baseUrl !== here.baseUrl);
  return (
    <>
      <h1 className="font-display text-xl font-semibold">{here.id ? t("You are not in {name}", { name: here.name }) : t("You are not in this workspace")}</h1>
      <p className="mb-5 mt-1 text-[13px] text-muted">
        {t("You are signed in as {email}, which does not belong here. Ask its owner or an admin to invite you.", { email: me.email })}
      </p>
      {mine.length > 0 && (
        <>
          <p className="mb-2 text-[13px] font-medium">{t("Your workspaces")}</p>
          <ul className="mb-5 space-y-1.5">
            {mine.map((m) => (
              <li key={m.workspace.baseUrl}>
                <a href={m.workspace.baseUrl} className="text-[13px] text-blue hover:underline">
                  {m.workspace.id ? m.workspace.name : t(m.workspace.name)}
                </a>
              </li>
            ))}
          </ul>
        </>
      )}
      <form action={signOutAction}>
        <button className="text-[13px] text-muted hover:text-ink hover:underline">{t("Sign out")}</button>
      </form>
    </>
  );
}
