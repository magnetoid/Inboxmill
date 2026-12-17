import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { getBrand } from "@/lib/email/brand";
import { getT } from "@/lib/i18n/server";
import { m } from "@/lib/i18n/translate";
import { titledBy } from "@/lib/page-title";
import { getPage, notReady } from "@/lib/pages/service";
import { requireUser } from "@/lib/session";
import { listForms } from "@/lib/site/forms";
import { getShop } from "@/lib/shop/connection";
import { baseUrl } from "@/lib/workspace/context";
import { PageEditor } from "./page-editor";

export const generateMetadata = titledBy(m("Landing page"), async (id) => (await getPage(id))?.name);

export default async function EditLandingPage({ params }: { params: Promise<{ id: string }> }) {
  await requireUser("view");
  const t = await getT();
  const p = await getPage((await params).id);
  if (!p) notFound();
  const [forms, brand, base, shop, why] = await Promise.all([listForms(), getBrand(), baseUrl(), getShop(), p.status === "live" ? notReady(p.blocks) : null]);
  return (
    <>
      <Link href="/forms" className="mb-4 inline-flex items-center gap-1.5 text-[13px] font-medium text-muted hover:text-ink">
        <ArrowLeft size={15} /> {t("Forms")}
      </Link>
      {why && <p role="alert" className="mb-4 rounded-xl bg-wheat-soft px-4 py-3 text-[13px]">{t("This page is live, but its form is not. Visitors see the page without it.")}</p>}
      <PageEditor
        page={{ id: p.id, name: p.name, slug: p.slug, title: p.title, description: p.description, status: p.status, blocks: p.blocks, styles: p.styles }}
        forms={forms.filter((f) => f.kind === "embedded").map((f) => ({ id: f.id, name: f.name, status: f.status }))}
        brand={brand}
        base={base}
        shop={!!shop}
      />
    </>
  );
}
