import { RoleProvider } from "@/components/role";
import { Shell } from "@/components/shell";
import { requireUser } from "@/lib/session";
import { getActiveProviderRow } from "@/lib/providers";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const owner = await requireUser("view");
  const provider = await getActiveProviderRow();
  return (
    <RoleProvider role={owner.role}>
      <Shell owner={{ name: owner.name, email: owner.email, role: owner.role }} sending={!!provider}>
        {children}
      </Shell>
    </RoleProvider>
  );
}
