import { ConfirmProvider } from "@/components/confirm";
import { RoleProvider } from "@/components/role";
import { Shell } from "@/components/shell";
import { requireUser } from "@/lib/session";
import { getActiveProviderRow } from "@/lib/providers";
import { currentWorkspace } from "@/lib/workspace/context";
import { workspacesFor } from "@/lib/workspace/service";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const owner = await requireUser("view");
  const [provider, here, mine] = await Promise.all([getActiveProviderRow(), currentWorkspace(), workspacesFor(owner.id)]);
  const workspaces = mine.map((m) => ({ name: m.workspace.name, url: m.workspace.baseUrl, current: m.workspace.baseUrl === here.baseUrl }));
  return (
    <RoleProvider role={owner.role}>
      <Shell owner={{ name: owner.name, email: owner.email, role: owner.role }} sending={!!provider} workspaces={workspaces}>
        <ConfirmProvider>{children}</ConfirmProvider>
      </Shell>
    </RoleProvider>
  );
}
