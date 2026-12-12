import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { requireUser } from "@/lib/session";
import { Importer } from "./importer";
import { getT } from "@/lib/i18n/server";
import { titled } from "@/lib/page-title";
import { m } from "@/lib/i18n/translate";

export const generateMetadata = titled(m("Import contacts"));

export default async function ImportPage() {
  await requireUser("view");
  const t = await getT();
  return (
    <div className="mx-auto max-w-3xl">
      <Link href="/audience" className="mb-4 inline-flex items-center gap-1.5 text-[13px] font-medium text-muted hover:text-ink">
        <ArrowLeft size={15} /> {t("Audience")}
      </Link>
      <h1 className="font-display text-[26px] font-semibold tracking-tight">{t("Import contacts")}</h1>
      <p className="mb-6 mt-1 text-muted">{t("Upload a CSV file. Existing contacts are updated, never duplicated, and nobody who unsubscribed is added back.")}</p>
      <Importer />
    </div>
  );
}
