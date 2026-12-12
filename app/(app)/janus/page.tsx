import { PageHeader } from "@/components/ui";
import { getT } from "@/lib/i18n/server";
import { can } from "@/lib/roles";
import { requireUser } from "@/lib/session";
import { conversation } from "@/lib/janus/chat";
import { getJanusSettings } from "@/lib/janus/settings";
import { Chat } from "./chat";

/** A name, the same in every language. */
export const generateMetadata = () => ({ title: "Janus" });

export default async function JanusPage() {
  const me = await requireUser("view");
  // Janus may hold full control of the server.
  const t = await getT();
  if (!can(me.role, "manage")) return <PageHeader title="Janus" lead={t("Only the owner and admins can talk to Janus.")} />;
  const [{ hasKey }, messages] = await Promise.all([getJanusSettings(), conversation()]);
  return <Chat ready={hasKey} initial={messages.map((m) => ({ id: m.id, role: m.role, text: m.text, error: m.error }))} />;
}
