import { Shell } from "@/components/shell";
import { requireOwner } from "@/lib/session";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const owner = await requireOwner();
  return <Shell owner={{ name: owner.name, email: owner.email }}>{children}</Shell>;
}
