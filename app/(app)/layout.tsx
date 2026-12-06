import { Shell } from "@/components/shell";
import { requireOwner } from "@/lib/session";
import { getActiveProviderRow } from "@/lib/providers";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const owner = await requireOwner();
  const provider = await getActiveProviderRow();
  return (
    <Shell owner={{ name: owner.name, email: owner.email }} sending={!!provider}>
      {children}
    </Shell>
  );
}
