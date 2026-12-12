import Link from "next/link";
import { Badge, PageHeader, Panel, td, th, type Tone } from "@/components/ui";
import { baseUrl } from "@/lib/workspace/context";
import { requireUser } from "@/lib/session";
import { formStats, siteSeen } from "@/lib/site/events";
import { listSites } from "@/lib/site/sites";
import { listForms } from "@/lib/site/forms";
import { InstallButton, KIND_LABEL, NewFormButton } from "./forms-client";
import { getShop } from "@/lib/shop/connection";
import { formRevenue } from "@/lib/shop/stats";
import { getFormat, getT } from "@/lib/i18n/server";
import { m } from "@/lib/i18n/translate";
import { titled } from "@/lib/page-title";

const statusTone: Record<string, Tone> = { live: "leaf", paused: "wheat", draft: "grey" };
const statusLabel: Record<string, string> = { live: m("Live"), paused: m("Paused"), draft: m("Draft") };

export const generateMetadata = titled(m("Forms"));

export default async function Forms() {
  await requireUser("view");
  const t = await getT();
  const fmt = await getFormat();
  const int = (n: number) => fmt.number(n);
  const [forms, stats, seen, sites] = await Promise.all([listForms(), formStats(), siteSeen(true), listSites()]);
  const shop = await getShop();
  const earned = shop ? await formRevenue(forms.map((x) => x.id)) : null;
  return (
    <>
      <PageHeader
        title={t("Forms")}
        lead={t("Popups, slide-ins, bars and signup boxes on your shop's site that turn visitors into contacts.")}
        actions={
          <>
            <InstallButton appUrl={await baseUrl()} seen={{ hosts: seen.hosts, last: seen.last?.toISOString() ?? null }} sites={sites} />
            <NewFormButton />
          </>
        }
      />
      {forms.length === 0 ? (
        <Panel>
          <p className="font-semibold">{t("No forms yet.")}</p>
          <p className="mt-1 max-w-[60ch] text-[13.5px] text-muted">{t("Make a form, add one script to your site, and the form appears there. You can change it here at any time without touching the site again.")}</p>
        </Panel>
      ) : (
        <Panel flush>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px]">
              <thead>
                <tr className="border-b border-line">
                  <th className={th}>{t("Form")}</th>
                  <th className={th}>{t("Status")}</th>
                  <th className={`${th} text-right`}>{t("Shown")}</th>
                  <th className={`${th} text-right`}>{t("Signups")}</th>
                  <th className={`${th} text-right`}>{t("Signup rate")}</th>
                  {earned && <th className={`${th} text-right`} title={t("What people ordered after they signed up here")}>{t("Sales since")}</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {forms.map((f) => {
                  const s = stats.get(f.id) ?? { views: 0, signups: 0 };
                  return (
                    <tr key={f.id} className="hover:bg-mist/50">
                      <td className={td}>
                        <Link href={`/forms/${f.id}`} className="font-medium hover:text-blue">{f.name}</Link>
                        <p className="text-xs text-muted">{[t(KIND_LABEL[f.kind]), ...(f.confirm ? [t("confirms by email")] : []), ...(f.contentB ? [t("A/B test running")] : [])].join(", ")}</p>
                      </td>
                      <td className={td}><Badge tone={statusTone[f.status]}>{t(statusLabel[f.status])}</Badge></td>
                      <td className={`${td} num text-right`}>{s.views ? int(s.views) : "–"}</td>
                      <td className={`${td} num text-right`}>{s.signups ? int(s.signups) : "–"}</td>
                      <td className={`${td} num text-right font-medium`}>{s.views ? fmt.percent(s.signups / s.views, 1) : "–"}</td>
                      {earned && <td className={`${td} num text-right font-medium`}>{earned.has(f.id) ? fmt.money(earned.get(f.id)!.revenueCents, shop!.currency) : "–"}</td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="border-t border-line px-5 py-3 text-xs text-muted">{t("“Shown” counts only visitors who agreed to cookies, so the real numbers are higher and the rate is approximate.")}</p>
        </Panel>
      )}
    </>
  );
}
