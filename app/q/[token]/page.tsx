import type { Metadata } from "next";
import { I18nProvider } from "@/components/i18n";
import { getBrand } from "@/lib/email/brand";
import { customerCatalog, customerT } from "@/lib/i18n/server";
import { surveyBehind } from "@/lib/surveys/service";
import { Answer } from "./answer";

export async function generateMetadata(): Promise<Metadata> {
  const t = await customerT();
  return { title: { absolute: t("Thank you") }, robots: { index: false }, referrer: "no-referrer" };
}

/** Where an answer in an email leads. Mail programs open links by themselves, so opening counts nothing: the page sends the answer. */
export default async function SurveyPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const t = await customerT();
  const [hit, brand] = await Promise.all([surveyBehind(token), getBrand()]);
  return (
    <main lang={t.locale} className="grid min-h-full place-items-center bg-mist px-4 py-10">
      <div className="w-full max-w-md">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {brand.logo && <img src={brand.logo} alt="" className="mx-auto mb-6 h-12 max-w-full object-contain" />}
        <div className="rounded-2xl bg-surface p-8 shadow-sm">
          {hit ? (
            <I18nProvider locale={t.locale} catalog={customerCatalog(t.locale)}>
              <Answer token={token} question={hit.reply.question} kind={hit.reply.kind} label={hit.reply.label} />
            </I18nProvider>
          ) : (
            <p className="text-center font-semibold">{t("This link is no longer valid.")}</p>
          )}
        </div>
      </div>
    </main>
  );
}
