import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { getActiveProviderRow } from "@/lib/providers";
import { productNames } from "@/lib/shop/products";
import { requireUser } from "@/lib/session";
import { formTestStats } from "@/lib/site/events";
import { getForm, knownThanks } from "@/lib/site/forms";
import { FormEditor } from "./editor";
import { customerT, getT } from "@/lib/i18n/server";
import { m } from "@/lib/i18n/translate";
import { STEP_HEADING } from "@/lib/site/form-content";
import { PHONE_NOTE, START_PRIZES, START_QUIZ } from "@/lib/site/form-designs";
import { titledBy } from "@/lib/page-title";

export const generateMetadata = titledBy(m("Form"), async (id) => (await getForm(id))?.name);

export default async function FormPage({ params }: { params: Promise<{ id: string }> }) {
  await requireUser("view");
  const t = await getT();
  // What the form starts with when the owner turns these on: words the shop's customers read, so in their language.
  const tc = await customerT();
  const starts = { phoneNote: tc(PHONE_NOTE), stepHeading: tc(STEP_HEADING), prizes: START_PRIZES.map((p) => ({ ...p, label: tc(p.label) })), quiz: { ask: tc(START_QUIZ.ask), result: tc(START_QUIZ.result), questions: START_QUIZ.questions.map((q) => ({ key: q.key, text: tc(q.text), options: q.options.map((o) => ({ label: tc(o.label) })) })) } };
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [f, provider] = await Promise.all([getForm(id), getActiveProviderRow()]);
  if (!f) notFound();
  const chosen = [f.content, f.contentB].flatMap((c) => c?.quiz?.questions.flatMap((q) => q.options.flatMap((o) => o.products ?? [])) ?? []);
  return (
    <>
      <Link href="/forms" className="mb-4 inline-flex items-center gap-1.5 text-[13px] font-medium text-muted hover:text-ink">
        <ArrowLeft size={15} /> {t("Forms")}
      </Link>
      <FormEditor productNames={await productNames([...new Set(chosen)])} form={{ id: f.id, name: f.name, kind: f.kind, status: f.status, content: f.content, trigger: f.trigger, tags: f.tags, confirm: f.confirm, contentB: f.contentB }} hasProvider={!!provider} test={f.contentB ? await formTestStats(f.id, f.testStartedAt) : null} starts={starts} thanks={knownThanks()} />
    </>
  );
}
