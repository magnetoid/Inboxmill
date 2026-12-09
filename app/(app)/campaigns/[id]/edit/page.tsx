import { notFound, redirect } from "next/navigation";
import { requireOwner } from "@/lib/session";
import { getCampaign } from "@/lib/campaigns/service";
import { listSavedFilters } from "@/lib/contacts/saved-filters";
import { listFieldNames } from "@/lib/contacts/service";
import { getBrand } from "@/lib/email/brand";
import { getFlow } from "@/lib/flows/service";
import { Editor } from "./editor";

export default async function EditCampaign({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ step?: string }> }) {
  await requireOwner();
  const { id } = await params;
  const { step } = await searchParams;
  const c = await getCampaign(id).catch(() => null);
  if (!c) notFound();
  if (c.status !== "draft" && c.status !== "scheduled") redirect(`/campaigns/${c.id}`);
  const [saved, fields, brand] = await Promise.all([listSavedFilters(), listFieldNames(), getBrand()]);
  const flow = c.flowId ? await getFlow(c.flowId) : null;
  return (
    <>
      {c.declineReason && (
        <p role="status" className="mb-4 rounded-xl bg-wheat-soft px-4 py-3 text-[13px]">
          <span className="font-semibold">You declined a send request for this campaign.</span> {c.declineReason}
        </p>
      )}
    <Editor
      campaign={{ id: c.id, name: c.name, subject: c.subject, previewText: c.previewText, mode: c.mode, blocks: c.blocks, html: c.html, styles: c.styles, filter: (c.filter as never) ?? null }}
      savedFilters={saved.map((s) => ({ id: s.id, name: s.name, filter: s.filter, count: s.count }))}
      fields={fields}
      brand={brand}
      flow={flow ? { id: flow.id, name: flow.name } : null}
      initialStep={typeof step === "string" ? step : undefined}
    />
    </>
  );
}
