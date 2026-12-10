import { requireUser } from "@/lib/session";
import { conversation } from "@/lib/janus/chat";
import { getJanusSettings } from "@/lib/janus/settings";
import { Chat } from "./chat";

export default async function JanusPage() {
  await requireUser("view");
  const [{ hasKey }, messages] = await Promise.all([getJanusSettings(), conversation()]);
  return <Chat ready={hasKey} initial={messages.map((m) => ({ id: m.id, role: m.role, text: m.text, error: m.error }))} />;
}
