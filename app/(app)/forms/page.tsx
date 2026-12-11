import Link from "next/link";
import { Badge, PageHeader, Panel, td, th, type Tone } from "@/components/ui";
import { baseUrl } from "@/lib/workspace/context";
import { requireUser } from "@/lib/session";
import { formStats, siteSeen } from "@/lib/site/events";
import { listSites } from "@/lib/site/sites";
import { listForms } from "@/lib/site/forms";
import { InstallButton, KIND_LABEL, NewFormButton } from "./forms-client";

const statusTone: Record<string, Tone> = { live: "leaf", paused: "wheat", draft: "grey" };
const statusLabel: Record<string, string> = { live: "Live", paused: "Paused", draft: "Draft" };
const int = (n: number) => n.toLocaleString("en-IE");

export default async function Forms() {
  await requireUser("view");
  const [forms, stats, seen, sites] = await Promise.all([listForms(), formStats(), siteSeen(true), listSites()]);
  return (
    <>
      <PageHeader
        title="Forms"
        lead="Popups, slide-ins, bars and signup boxes on your shop's site that turn visitors into contacts."
        actions={
          <>
            <InstallButton appUrl={await baseUrl()} seen={{ hosts: seen.hosts, last: seen.last?.toISOString() ?? null }} sites={sites} />
            <NewFormButton />
          </>
        }
      />
      {forms.length === 0 ? (
        <Panel>
          <p className="font-semibold">No forms yet.</p>
          <p className="mt-1 max-w-[60ch] text-[13.5px] text-muted">Make a form, add one script to your site, and the form appears there. You can change it here at any time without touching the site again.</p>
        </Panel>
      ) : (
        <Panel flush>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px]">
              <thead>
                <tr className="border-b border-line">
                  <th className={th}>Form</th>
                  <th className={th}>Status</th>
                  <th className={`${th} text-right`}>Shown</th>
                  <th className={`${th} text-right`}>Signups</th>
                  <th className={`${th} text-right`}>Signup rate</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {forms.map((f) => {
                  const s = stats.get(f.id) ?? { views: 0, signups: 0 };
                  return (
                    <tr key={f.id} className="hover:bg-mist/50">
                      <td className={td}>
                        <Link href={`/forms/${f.id}`} className="font-medium hover:text-blue">{f.name}</Link>
                        <p className="text-xs text-muted">{KIND_LABEL[f.kind]}{f.confirm ? ", confirms by email" : ""}{f.contentB ? ", A/B test running" : ""}</p>
                      </td>
                      <td className={td}><Badge tone={statusTone[f.status]}>{statusLabel[f.status]}</Badge></td>
                      <td className={`${td} num text-right`}>{s.views ? int(s.views) : "–"}</td>
                      <td className={`${td} num text-right`}>{s.signups ? int(s.signups) : "–"}</td>
                      <td className={`${td} num text-right font-medium`}>{s.views ? `${((s.signups / s.views) * 100).toFixed(1)}%` : "–"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="border-t border-line px-5 py-3 text-xs text-muted">“Shown” counts only visitors who agreed to cookies, so the real numbers are higher and the rate is approximate.</p>
        </Panel>
      )}
    </>
  );
}
