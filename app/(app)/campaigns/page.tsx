import Link from "next/link";
import { Mail } from "lucide-react";
import { Badge, PageHeader, Panel, td, th, type Tone } from "@/components/ui";
import { getFormat, getT } from "@/lib/i18n/server";
import { m } from "@/lib/i18n/translate";
import { requireUser } from "@/lib/session";
import { listCampaignPage, type CampaignStatus } from "@/lib/campaigns/service";
import { listStats } from "@/lib/campaigns/stats";
import { NewCampaign } from "@/components/new-campaign";
import { RowActions } from "./list-client";
import { titled } from "@/lib/page-title";

const tabs = [
  { key: "all", label: m("All"), statuses: undefined },
  { key: "sent", label: m("Sent"), statuses: ["sending", "paused", "sent", "cancelled"] },
  { key: "scheduled", label: m("Scheduled"), statuses: ["scheduled"] },
  { key: "approval", label: m("Waiting for approval"), statuses: ["awaiting_approval"] },
  { key: "draft", label: m("Draft"), statuses: ["draft"] },
] as const satisfies readonly { key: string; label: string; statuses?: readonly CampaignStatus[] }[];

const statusLabel: Record<CampaignStatus, [string, Tone]> = {
  draft: [m("Draft"), "grey"],
  scheduled: [m("Scheduled"), "wheat"],
  sending: [m("Sending"), "blue"],
  paused: [m("Paused"), "wheat"],
  sent: [m("Sent"), "leaf"],
  cancelled: [m("Cancelled"), "grey"],
  awaiting_approval: [m("Waiting for approval"), "wheat"],
};

export const generateMetadata = titled(m("Campaigns"));

export default async function Campaigns({ searchParams }: { searchParams: Promise<{ status?: string; page?: string }> }) {
  await requireUser("view");
  const t = await getT();
  const f = await getFormat();
  const when = (d: Date | null) => (d ? f.dateWith(d, { day: "numeric", month: "short" }) : null);
  const { status, page: asked } = await searchParams;
  const tab = tabs.find((x) => x.key === status) ?? tabs[0];
  const { rows, page, pages } = await listCampaignPage(tab.statuses ? [...tab.statuses] : undefined, Number(asked));
  const stats = await listStats(rows.map((r) => r.id), { unsubscribed: false });
  const qs = (p: number) => `/campaigns?${new URLSearchParams({ ...(tab.key === "all" ? {} : { status: tab.key }), page: String(p) })}`;
  const pct = (part: number, whole: number) => (whole ? f.percent(part / whole) : "–");

  return (
    <>
      <PageHeader title={t("Campaigns")} lead={t("One-off emails to everyone subscribed or to a saved filter.")} actions={<NewCampaign />} />

      <div className="mb-4 flex gap-1 overflow-x-auto" role="tablist">
        {tabs.map((x) => (
          <Link
            key={x.key}
            href={x.key === "all" ? "/campaigns" : `/campaigns?status=${x.key}`}
            role="tab"
            aria-selected={tab.key === x.key}
            className={`shrink-0 whitespace-nowrap rounded-lg px-3 py-1.5 text-[13px] font-medium ${tab.key === x.key ? "bg-ink text-white" : "text-muted hover:bg-surface"}`}
          >
            {t(x.label)}
          </Link>
        ))}
      </div>

      <Panel flush>
        {rows.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-6 py-14 text-center">
            <Mail className="text-blue" />
            <p className="font-semibold">{tab.key === "all" ? t("No campaigns yet. Write your first one.") : t("Nothing here yet.")}</p>
            {tab.key === "all" && <NewCampaign />}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-[13.5px]">
              <thead>
                <tr className="border-b border-line">
                  <th className={th}>{t("Campaign")}</th>
                  <th className={th}>{t("Status")}</th>
                  <th className={`${th} text-right`}>{t("Recipients")}</th>
                  <th className={`${th} text-right`}>{t("Opened")}</th>
                  <th className={`${th} text-right`}>{t("Clicked")}</th>
                  <th className={th}><span className="sr-only">{t("Actions")}</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((c) => {
                  const [label, tone] = statusLabel[c.status];
                  const editable = c.status === "draft";
                  const st = stats.get(c.id)!;
                  return (
                    <tr key={c.id} className="hover:bg-mist/50">
                      <td className={td}>
                        <Link href={editable ? `/campaigns/${c.id}/edit` : `/campaigns/${c.id}`} className="font-medium hover:text-blue">
                          {c.name}
                        </Link>
                        <p className="text-xs text-muted">
                          {c.subject || t("No subject yet")}
                          {when(c.startedAt ?? c.scheduledAt) ? `, ${when(c.startedAt ?? c.scheduledAt)}` : ""}
                        </p>
                      </td>
                      <td className={td}><Badge tone={tone}>{t(label)}</Badge></td>
                      <td className={`${td} num text-right`}>{st.recipients ? f.number(st.recipients) : <span className="text-muted">–</span>}</td>
                      <td className={`${td} num text-right`}>{st.delivered ? pct(st.opened, st.delivered) : <span className="text-muted">–</span>}</td>
                      <td className={`${td} num text-right`}>{st.delivered ? pct(st.clicked, st.delivered) : <span className="text-muted">–</span>}</td>
                      <td className={`${td} text-right`}><RowActions id={c.id} canDelete={c.status === "draft"} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {pages > 1 && (
          <div className="num flex items-center justify-between border-t border-line px-5 py-3 text-[13px]">
            <span className="text-muted">{t("Page {page} of {pages}", { page, pages })}</span>
            <div className="flex gap-2">
              {page > 1 && (
                <Link href={qs(page - 1)} className="rounded-lg border border-line px-3 py-1.5 font-medium hover:bg-mist">
                  {t("Previous")}
                </Link>
              )}
              {page < pages && (
                <Link href={qs(page + 1)} className="rounded-lg border border-line px-3 py-1.5 font-medium hover:bg-mist">
                  {t("Next")}
                </Link>
              )}
            </div>
          </div>
        )}
      </Panel>
    </>
  );
}
