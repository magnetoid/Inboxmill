import { notFound } from "next/navigation";
import { requireUser } from "@/lib/session";
import { flowStepStats, getFlow, listFlows } from "@/lib/flows/service";
import { listFieldNames, listTagNames } from "@/lib/contacts/service";
import { getTextSettings } from "@/lib/channels/settings";
import { getActiveProviderRow } from "@/lib/providers";
import { HoldoutPanel } from "@/components/holdout";
import { flowHoldout } from "@/lib/campaigns/holdout";
import { FlowEditor } from "./flow-editor";
import { titledBy } from "@/lib/page-title";
import { m } from "@/lib/i18n/translate";

export const generateMetadata = titledBy(m("Flow"), async (id) => (await getFlow(id))?.name);

export default async function FlowPage({ params }: { params: Promise<{ id: string }> }) {
  await requireUser("view");
  const { id } = await params;
  const f = await getFlow(id);
  if (!f) notFound();
  const [stats, rows, tags, fields, text, provider, holdout] = await Promise.all([flowStepStats(id), listFlows(), listTagNames(), listFieldNames(), getTextSettings(), getActiveProviderRow(), flowHoldout(id)]);
  const counts = rows.find((r) => r.id === id);
  return (
    <>
    <FlowEditor
      flow={{ id: f.id, name: f.name, status: f.status, trigger: f.trigger, steps: f.steps, agentNote: f.agentNote, holdoutPercent: f.holdoutPercent, transactional: f.transactional }}
      stats={stats}
      counts={{ held: counts?.held ?? 0, entered: counts?.entered ?? 0, waiting: counts?.waiting ?? 0, done: counts?.done ?? 0, left: counts?.left ?? 0 }}
      tags={tags}
      fields={fields}
      ready={{ email: !!provider, sms: !!text?.smsFrom, whatsapp: !!text?.whatsappFrom }}
    />
    {holdout && <HoldoutPanel r={holdout} what="flow" className="mt-5" />}
    </>
  );
}
