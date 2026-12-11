import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { getActiveProviderRow } from "@/lib/providers";
import { requireUser } from "@/lib/session";
import { formTestStats } from "@/lib/site/events";
import { getForm } from "@/lib/site/forms";
import { FormEditor } from "./editor";

export default async function FormPage({ params }: { params: Promise<{ id: string }> }) {
  await requireUser("view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [f, provider] = await Promise.all([getForm(id), getActiveProviderRow()]);
  if (!f) notFound();
  return (
    <>
      <Link href="/forms" className="mb-4 inline-flex items-center gap-1.5 text-[13px] font-medium text-muted hover:text-ink">
        <ArrowLeft size={15} /> Forms
      </Link>
      <FormEditor form={{ id: f.id, name: f.name, kind: f.kind, status: f.status, content: f.content, trigger: f.trigger, tags: f.tags, confirm: f.confirm, contentB: f.contentB }} hasProvider={!!provider} test={f.contentB ? await formTestStats(f.id, f.testStartedAt) : null} />
    </>
  );
}
