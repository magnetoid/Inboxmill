import Link from "next/link";
import { PageHeader, Panel } from "@/components/ui";
import { getT } from "@/lib/i18n/server";
import { listBoosts } from "@/lib/social/boosts";
import { platformLabel } from "@/lib/social/platforms";
import { requireUser } from "@/lib/session";
import { quiet } from "../../forms/styles";
import { BoostCard } from "./card";
import { titled } from "@/lib/page-title";
import { m } from "@/lib/i18n/translate";

export const generateMetadata = titled(m("Boosts"));

export default async function Boosts() {
  await requireUser("view");
  const t = await getT();
  const rows = await listBoosts();
  return (
    <>
      <PageHeader title={t("Boosts")} lead={t("Posts you pay Facebook or Instagram to show to more people. Open a published post to boost it.")} actions={<Link href="/social" className={quiet}>{t("All posts")}</Link>} />
      {rows.length === 0 ? (
        <Panel>
          <p className="text-[13.5px] text-muted">{t("No boosts yet.")}</p>
        </Panel>
      ) : (
        <div className="space-y-5">
          {rows.map((r) => (
            <BoostCard key={r.boost.id} boost={r.boost} title={<Link href={`/social/${r.postId}`} className="hover:underline">{platformLabel(r.platform)}: {r.text.slice(0, 80) || t("Post")}</Link>} />
          ))}
        </div>
      )}
    </>
  );
}
