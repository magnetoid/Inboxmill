import Link from "next/link";
import { Badge, PageHeader, Panel, td, th, type Tone } from "@/components/ui";
import { baseUrl } from "@/lib/workspace/context";
import { requireUser } from "@/lib/session";
import { formStats, siteSeen } from "@/lib/site/events";
import { listSites } from "@/lib/site/sites";
import { listForms } from "@/lib/site/forms";
import { listPages } from "@/lib/pages/service";
import { NewPageButton } from "./pages/new-page";
import { KIND_LABEL } from "@/lib/site/form-content";
import { InstallButton, NewFormButton } from "./forms-client";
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
  const [forms, stats, seen, sites, pages] = await Promise.all([listForms(), formStats(), siteSeen(true), listSites(), listPages()]);
  const shop = await getShop();
  const earned = shop ? await formRevenue(forms.map((x) => x.id)) : null;
  // Nothing here yet: both ways to begin stand together at the top, and each button is on the page once.
  const bare = !forms.length && !pages.length;
  return (
    <>
      <PageHeader
        title={t("Forms")}
        lead={t("Popups, slide-ins, bars and signup boxes on your site that turn visitors into subscribers.")}
        actions={
          <>
            <InstallButton appUrl={await baseUrl()} seen={{ hosts: seen.hosts, last: seen.last?.toISOString() ?? null }} sites={sites} />
            {forms.length > 0 && <NewFormButton />}
          </>
        }
      />
      {forms.length === 0 ? (
        <Panel>
          <p className="font-semibold">{t("No forms yet.")}</p>
          <p className="mt-1 max-w-[60ch] text-[13.5px] text-muted">{t("Make a form, add one script to your site, and the form appears there. You can change it here at any time without touching the site again.")}</p>
          {bare && <p className="mt-2 max-w-[60ch] text-[13.5px] text-muted">{t("Or make a landing page: a page of its own for signing up. Inboxmill hosts it and gives you a link to share, so you need no website.")}</p>}
          <div className="mt-4 flex flex-wrap gap-2">
            <NewFormButton />
            {bare && <NewPageButton forms={[]} />}
          </div>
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
      {!bare && <section className="mt-10">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="font-display text-xl font-semibold">{t("Landing pages")}</h2>
            <p className="mt-1 max-w-[60ch] text-[13.5px] text-muted">{t("A page of its own for signing up, to link from an ad, a post or a QR code. Inboxmill hosts it, so it works without a site of your own.")}</p>
          </div>
          <NewPageButton forms={forms.filter((f) => f.kind === "embedded").map((f) => ({ id: f.id, name: f.name }))} />
        </div>
        {pages.length > 0 && (
          <Panel flush>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px]">
                <thead>
                  <tr className="border-b border-line">
                    <th className={th}>{t("Page")}</th>
                    <th className={th}>{t("Status")}</th>
                    <th className={`${th} text-right`}>{t("Opened")}</th>
                    <th className={`${th} text-right`}>{t("Signups")}</th>
                    <th className={`${th} text-right`}>{t("Signup rate")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {pages.map((p) => (
                    <tr key={p.id} className="hover:bg-mist/50">
                      <td className={td}>
                        <Link href={`/forms/pages/${p.id}`} className="font-medium hover:text-blue">{p.name}</Link>
                        <p className="text-xs text-muted">/p/{p.slug}</p>
                      </td>
                      <td className={td}><Badge tone={statusTone[p.status]}>{t(statusLabel[p.status])}</Badge></td>
                      <td className={`${td} num text-right`}>{p.views ? int(p.views) : "–"}</td>
                      <td className={`${td} num text-right`}>{p.signups ? int(p.signups) : "–"}</td>
                      <td className={`${td} num text-right font-medium`}>{p.views ? fmt.percent(p.signups / p.views, 1) : "–"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
        )}
      </section>}
    </>
  );
}
