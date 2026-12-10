import { notFound } from "next/navigation";
import { requireUser } from "@/lib/session";
import { flowStepStats, getFlow, listFlows } from "@/lib/flows/service";
import { listFieldNames, listTagNames } from "@/lib/contacts/service";
import { getTextSettings } from "@/lib/channels/settings";
import { getActiveProviderRow } from "@/lib/providers";
import { FlowEditor } from "./flow-editor";

export default async function FlowPage({ params }: { params: Promise<{ id: string }> }) {
  await requireUser("view");
  const { id } = await params;
  const f = await getFlow(id);
  if (!f) notFound();
  const [stats, rows, tags, fields, text, provider] = await Promise.all([flowStepStats(id), listFlows(), listTagNames(), listFieldNames(), getTextSettings(), getActiveProviderRow()]);
  const counts = rows.find((r) => r.id === id);
  return (
    <FlowEditor
      flow={{ id: f.id, name: f.name, status: f.status, trigger: f.trigger, steps: f.steps, agentNote: f.agentNote }}
      stats={stats}
      counts={{ entered: counts?.entered ?? 0, waiting: counts?.waiting ?? 0, done: counts?.done ?? 0, left: counts?.left ?? 0 }}
      tags={tags}
      fields={fields}
      ready={{ email: !!provider, sms: !!text?.smsFrom, whatsapp: !!text?.whatsappFrom }}
    />
  );
}
